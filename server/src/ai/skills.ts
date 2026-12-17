/** 加载已启用的 Skill，并以受限上下文形式提供给 Agent。 */

import { listSkillFilesBySkillIds } from '../modules/skills/public.js';
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import { findEnabledSkillFile, listEnabledSkillRows, listSkillFileContents } from '../modules/ai/index.js';

export interface Skill {
  id: number;
  name: string;
  description: string;
  content: string;
  scope: 'global' | 'project';
  project_id: number | null;
  enabled: number;
  when_to_use?: string;
  allowed_tools?: string[];
  priority?: number;
  files: { path: string; size: number; content_type: string }[];
}

export interface ParsedSkillContent {
  frontmatter: Record<string, any>;
  body: string;
}

export function parseSkillContent(raw: string): ParsedSkillContent {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { frontmatter: {}, body: raw };
  const meta: Record<string, any> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (key === 'allowed-tools' || key === 'tools') {
      value = value.replace(/^\[|\]$/g, '');
      meta[key] = value.split(',').map((item) => item.trim()).filter(Boolean);
    } else if (/^(true|false)$/i.test(value)) {
      meta[key] = value.toLowerCase() === 'true';
    } else if (/^-?\d+(\.\d+)?$/.test(value)) {
      meta[key] = Number(value);
    } else {
      meta[key] = value.replace(/^["']|["']$/g, '');
    }
  }
  return { frontmatter: meta, body: m[2].trim() };
}

async function filesForSkills(ids: number[]): Promise<Map<number, Skill['files']>> {
  const out = new Map<number, Skill['files']>();
  if (!ids.length) return out;
  const rows = await listSkillFilesBySkillIds(ids);
  for (const row of rows) {
    const files = out.get(Number(row.skill_id)) || [];
    files.push({ path: row.path, size: row.size, content_type: row.content_type });
    out.set(Number(row.skill_id), files);
  }
  return out;
}

export async function loadSkills(projectId?: number): Promise<Skill[]> {
  const rows = await listEnabledSkillRows(projectId);
  const fileMap = await filesForSkills(rows.map((row) => row.id));
  return rows.map((row) => {
    const { frontmatter } = parseSkillContent(String(row.content || ''));
    return {
      id: row.id,
      name: row.name,
      description: row.description || frontmatter.description || '',
      content: row.content,
      scope: row.scope,
      project_id: row.project_id,
      enabled: row.enabled,
      when_to_use: frontmatter.when_to_use || '',
      allowed_tools: frontmatter['allowed-tools'] || frontmatter.tools || undefined,
      priority: frontmatter.priority,
      files: fileMap.get(row.id) || [],
    };
  });
}

function scoreSkill(skill: Skill, userText: string): number {
  const target = `${skill.name} ${skill.description} ${skill.when_to_use || ''}`.toLowerCase();
  const keywords = userText.toLowerCase().match(/[\u4e00-\u9fa5a-z0-9]{2,}/g) || [];
  let score = 0;
  for (const keyword of keywords) if (target.includes(keyword)) score += 2;
  const description = `${skill.description} ${skill.when_to_use || ''}`.toLowerCase();
  if (description && userText.length >= 2 && description.includes(userText.toLowerCase().slice(0, Math.min(8, userText.length)))) score += 5;
  return score;
}

export async function selectRelevantSkills(projectId: number | undefined, userText: string): Promise<Skill[]> {
  const skills = await loadSkills(projectId);
  const described = skills.filter((skill) => (skill.description || skill.when_to_use || '').trim());
  const undescribed = skills.filter((skill) => !(skill.description || skill.when_to_use || '').trim());
  const ranked = described.map((skill) => ({ skill, score: scoreSkill(skill, userText) }))
    .sort((a, b) => b.score - a.score || (b.skill.priority ?? 0) - (a.skill.priority ?? 0));
  const matched = ranked.filter((item) => item.score > 0).map((item) => item.skill);
  const unmatched = ranked.filter((item) => item.score === 0).slice(0, 2).map((item) => item.skill);
  const selected: Skill[] = [];
  for (const skill of [...matched, ...undescribed.slice(0, 2), ...unmatched]) {
    if (selected.length >= 6) break;
    if (!selected.some((item) => item.id === skill.id)) selected.push(skill);
  }
  return selected;
}

const MAX_SKILL_BODY_CHARS = 4000;

export type RequirementKind = 'api' | 'ui' | 'mixed';

const API_SIGNAL_RE = /接口|入参|出参|报文|请求|响应|HTTPS?|API|REST|JSON|幂等|鉴权|并发|吞吐|限流|SLA|回调|Webhook/gi;
const UI_SIGNAL_RE = /页面|弹窗|按钮|点击|输入框|下拉|表单|列表|菜单|浏览器|适配|分辨率|响应式|布局|视口|移动端|小程序|导航|滚动|图标/gi;

/** 需求类型粗判：只决定按「适用」标记筛选哪些附属文件，拿不准时按 mixed 全量（预算内宁多勿漏） */
function guessRequirementKind(text: string): RequirementKind {
  const api = (text.match(API_SIGNAL_RE) || []).length;
  const ui = (text.match(UI_SIGNAL_RE) || []).length;
  if (api > ui * 2) return 'api';
  if (ui > api * 2) return 'ui';
  return 'mixed';
}

/** 附属文件注入总预算（字符），按含候选文件的技能数均分份额；装不下的文件头截断注入 */
const INLINE_FILES_BUDGET_CHARS = 14_000;
/** 头截断的最小额度：低于该值的剩余份额注入碎片没有意义，整文件丢弃 */
const INLINE_FILE_MIN_CHARS = 2000;
const NON_TEXT_FILE_RE = /\.(ya?ml|json|png|jpe?g|gif|svg|webp)$/i;
const BASELINE_FILE_RE = /(baseline|rule|gate|matrix|checklist|coverage)/i;

async function loadSkillFileContents(skillId: number): Promise<{ path: string; content: string }[]> {
  return listSkillFileContents(skillId);
}

/** 附属文件 frontmatter 的「适用: API|UI|通用」标记与需求类型的匹配；文件无标记时回退到技能名推断的适用域，再无则视为通用 */
function fileApplies(marker: string, kind: RequirementKind): boolean {
  const m = marker.toLowerCase();
  if (kind === 'mixed' || !m || m.includes('通用') || m.includes('all')) return true;
  if (kind === 'api') return m.includes('api');
  return /\bui\b|界面|页面/.test(m);
}

/** 从技能名推断默认适用域：存量技能包的附属文件没有「适用」标记，靠包名路由，避免跨域基线占满预算 */
function skillKindFromName(name: string): RequirementKind {
  const n = name.toLowerCase();
  if (/api|接口/.test(n)) return 'api';
  if (/\bui\b|界面|页面/.test(n)) return 'ui';
  return 'mixed';
}

/** 技能内候选附属文件：过滤二进制/清单类，按「适用」标记与需求类型路由，基线类文件排前 */
async function rankSkillFiles(skill: Skill, kind: RequirementKind): Promise<{ skillName: string; path: string; content: string }[]> {
  const skillDefault = skillKindFromName(skill.name);
  return (await loadSkillFileContents(skill.id))
    .filter((file) => !NON_TEXT_FILE_RE.test(file.path))
    .map((file) => ({
      skillName: skill.name,
      path: file.path,
      content: file.content,
      applicable: String(parseSkillContent(file.content).frontmatter['适用'] ?? '') || skillDefault,
    }))
    .filter((file) => fileApplies(file.applicable, kind))
    .map(({ skillName, path, content }) => ({ skillName, path, content }))
    // 覆盖基线类文件优先注入，其余（格式/映射说明类）靠后
    .sort((a, b) => Number(BASELINE_FILE_RE.test(b.path)) - Number(BASELINE_FILE_RE.test(a.path)) || a.path.localeCompare(b.path));
}

async function buildInlineFilesText(skills: Skill[], userText: string, opts?: SkillContextOptions): Promise<string> {
  if (!opts?.inlineFiles) return '';
  const kind = guessRequirementKind(userText);
  const queues = (await Promise.all(skills.map((skill) => rankSkillFiles(skill, kind)))).filter((queue) => queue.length);
  if (!queues.length) return '';
  // 按含候选文件的技能数均分预算，多技能包共存时不被先到的包吃光
  const share = Math.ceil(INLINE_FILES_BUDGET_CHARS / queues.length);
  const blocks: string[] = [];
  for (const queue of queues) {
    let remaining = share;
    for (const file of queue) {
      if (remaining <= 0) break;
      if (file.content.length <= remaining) {
        blocks.push(`【${file.skillName} / ${file.path}】\n${file.content.trim()}`);
        remaining -= file.content.length;
      } else if (remaining >= INLINE_FILE_MIN_CHARS) {
        // 装不下的文件头截断注入（核心基线集中在文件前部），低于最小截断额度的整文件丢弃
        blocks.push(`【${file.skillName} / ${file.path}（超出预算已截断）】\n${file.content.slice(0, remaining).trim()}…`);
        remaining = 0;
      }
    }
  }
  if (!blocks.length) return '';
  return `\n\n---\n\n以下为上述 Skill 的附属规范文件（已按需求类型筛选、预算截断注入），覆盖基线与质量门槛以这些文件为准：\n\n${blocks.join('\n\n---\n\n')}`;
}

/** 按名称匹配用户通过 / 显式引用的技能（大小写不敏感、支持名称片段） */
async function matchSkillsByNames(projectId: number | undefined, names: string[]): Promise<Skill[]> {
  const wanted = names.map((name) => name.toLowerCase()).filter(Boolean);
  if (!wanted.length) return [];
  return (await loadSkills(projectId)).filter((skill) => wanted.some((name) => skill.name.toLowerCase().includes(name)));
}

export interface SkillContextOptions {
  /** 由服务端代读附属基线文件注入上下文。供没有 read_skill_file 工具的一次性调用（提取/评审）使用。 */
  inlineFiles?: boolean;
}

export async function skillContext(projectId?: number, userText = '', forceNames: string[] = [], opts?: SkillContextOptions): Promise<string> {
  const forced = await matchSkillsByNames(projectId, forceNames);
  const rest = (await selectRelevantSkills(projectId, userText)).filter((skill) => !forced.some((item) => item.id === skill.id));
  const skills = [...forced, ...rest].slice(0, Math.max(6, forced.length));
  if (!skills.length) return '';
  const body = skills.map((skill) => {
    const text = parseSkillContent(skill.content).body;
    const content = text.length > MAX_SKILL_BODY_CHARS ? `${text.slice(0, MAX_SKILL_BODY_CHARS)}\n…（入口文件已截断）` : text;
    const manifest = skill.files.length
      ? `\n附属文件：${skill.files.map((file) => file.path).join('、')}。需要其中内容时，调用 read_skill_file。`
      : '';
    const pinned = forced.some((item) => item.id === skill.id) ? '（用户显式引用，优先严格遵循）' : '';
    return `### Skill: ${skill.name}${pinned}${skill.description ? `\n说明：${skill.description}` : ''}\n${content}${manifest}`;
  }).join('\n\n---\n\n');
  const filesText = await buildInlineFilesText(skills, userText, opts);
  return `以下 Skills 指令与当前任务相关，必须严格遵循：\n\n${body}${filesText}`;
}

export async function readSkillFile(projectId: number | undefined, skillId: number, path: string): Promise<{ path: string; content: string; content_type: string } | null> {
  const row = await findEnabledSkillFile(projectId, skillId, path);
  return row || null;
}

export const readSkillFileTool: AgentTool = {
  name: 'read_skill_file',
  description: '读取当前已启用 Skill 包中的辅助文件。只有在相关 Skill 的入口文件列出附属文件且任务确实需要该文件时调用。',
  inputSchema: {
    type: 'object',
    properties: {
      SkillID: { type: 'integer', description: 'Skill 的 ID' },
      路径: { type: 'string', description: '入口文件列出的相对路径，例如 references/api.md' },
    },
    required: ['SkillID', '路径'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const file = await readSkillFile(ctx.projectId, Number(input.SkillID), String(input.路径 || ''));
    if (!file) return { success: false, error: '未找到可读取的 Skill 文件，或该 Skill 不属于当前项目范围' };
    if (file.content_type.includes('base64')) return { success: false, error: '该 Skill 资源为二进制文件，不能直接注入模型上下文' };
    return { success: true, data: { 路径: file.path, 内容: file.content.slice(0, 30_000) } };
  },
};
