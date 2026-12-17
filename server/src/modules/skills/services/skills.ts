/**
 * Skills 域应用服务：承接参数校验、上传文件解析、序列化、事务边界与业务异常，
 * 数据访问全部下沉到 repositories/skills.ts。
 */
import { ApiError } from '../../../errors.js';
import { asyncDb, now } from '../../../db.js';
import { parseSkillContent } from '../../../ai/skills.js';
import * as skillRepository from '../repositories/skills.js';

/** 上传文件的最小结构（@koa/multer 的 File 可直接传入）。 */
export interface UploadedSkillFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
  /** 目录上传时由浏览器写入的相对路径。 */
  webkitRelativePath?: string;
}

export interface SerializedSkill extends skillRepository.SkillRow {
  files: skillRepository.SkillFileSummaryRow[];
}

/** 归一化客户端提交的相对路径：统一斜杠并剔除空段与穿越段。 */
function normalizeSkillPath(raw: string): string {
  return String(raw || '').replace(/\\/g, '/').split('/').filter((part) => part && part !== '.' && part !== '..').join('/');
}

/** 二进制文件按 base64 入库，文本按 UTF-8 入库。 */
function toStoredContent(file: UploadedSkillFile): { content: string; contentType: string } {
  const binary = /\.(png|jpe?g|gif|webp|ico|pdf|zip|woff2?|ttf)$/i.test(file.originalname);
  return binary
    ? { content: file.buffer.toString('base64'), contentType: `${file.mimetype || 'application/octet-stream'};base64` }
    : { content: file.buffer.toString('utf-8'), contentType: file.mimetype || 'text/plain' };
}

/** 批量附加文件清单，避免逐条技能查询。 */
async function serializeSkills(rows: skillRepository.SkillRow[]): Promise<SerializedSkill[]> {
  const ids = rows.map((row) => row.id);
  if (!ids.length) return [];
  const files = await skillRepository.listSkillFilesBySkillIds(ids);
  const fileMap = new Map<number, skillRepository.SkillFileSummaryRow[]>();
  for (const file of files) {
    const existing = fileMap.get(file.skill_id);
    if (existing) existing.push(file);
    else fileMap.set(file.skill_id, [file]);
  }
  return rows.map((row) => ({ ...row, files: fileMap.get(row.id) || [] }));
}

export async function listSkills(projectIdRaw: unknown): Promise<SerializedSkill[]> {
  const projectId = projectIdRaw ? Number(projectIdRaw) : null;
  const rows = projectId
    ? await skillRepository.listSkills(projectId)
    : await skillRepository.listSkills(null);
  return serializeSkills(rows);
}

export async function createSkill(
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const name = String(body?.name || '').trim();
  const content = String(body?.content || '');
  if (!name || !content.trim()) throw new ApiError(400, '名称和内容必填');

  const scope = body?.scope === 'project' ? 'project' : 'global';
  const projectId = scope === 'project' ? Number(body?.project_id) || null : null;
  const id = await asyncDb.tx(async (tx) => {
    const skillId = await skillRepository.insertSkill({
      name,
      description: String(body?.description || ''),
      content,
      scope,
      projectId,
      enabled: body?.enabled === false ? 0 : 1,
    }, tx);
    await skillRepository.insertSkillFile(skillId, {
      path: 'SKILL.md',
      content,
      contentType: 'text/markdown',
      size: Buffer.byteLength(content),
    }, tx);
    return skillId;
  });
  return { id };
}

export async function updateSkill(
  id: string,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const scope = body?.scope === 'project' ? 'project' : 'global';
  const projectId = scope === 'project' ? Number(body?.project_id) || null : null;
  const content = String(body?.content || '');
  const hasContent = body?.content !== undefined;

  await asyncDb.tx(async (tx) => {
    await skillRepository.updateSkill(id, {
      name: String(body?.name || '').trim(),
      description: String(body?.description || ''),
      content,
      scope,
      projectId,
      enabled: body?.enabled === false ? 0 : 1,
      updatedAt: now(),
    }, tx);
    if (hasContent) {
      await skillRepository.upsertSkillFile(id, {
        path: 'SKILL.md',
        content,
        contentType: 'text/markdown',
        size: Buffer.byteLength(content),
      }, tx);
    }
  });
  return { ok: true };
}

export async function deleteSkill(id: string): Promise<{ ok: true }> {
  await skillRepository.deleteSkill(id);
  return { ok: true };
}

export interface ImportSkillResult {
  id: number;
  name: string;
  files: number;
}

export async function importSkill(
  files: UploadedSkillFile[],
  body: Record<string, unknown> | undefined,
): Promise<ImportSkillResult> {
  if (!files.length) throw new ApiError(400, '请上传 Skill 包文件');

  const entries = files.map((file) => ({
    file,
    path: normalizeSkillPath(file.webkitRelativePath || file.originalname),
  }));
  const entry = entries.find((item) => /(^|\/)skill\.md$/i.test(item.path))
    || (entries.length === 1 ? entries[0] : undefined);
  if (!entry) throw new ApiError(400, 'Skill 包必须包含 SKILL.md 入口文件');

  const entryData = toStoredContent(entry.file);
  const parsed = parseSkillContent(entryData.content);
  const projectId = body?.project_id ? Number(body.project_id) : null;
  const parent = entry.path.includes('/') ? entry.path.split('/').slice(0, -1).join('/') : '';
  const name = String(parsed.frontmatter.name || parent.split('/').pop() || entry.path.replace(/\.md$/i, '')).trim();
  const description = String(parsed.frontmatter.description || '');

  const id = await asyncDb.tx(async (tx) => {
    const skillId = await skillRepository.insertSkill({
      name,
      description,
      content: entryData.content,
      scope: projectId ? 'project' : 'global',
      projectId,
      enabled: 1,
    }, tx);
    for (const item of entries) {
      const data = toStoredContent(item.file);
      const itemPath = parent && item.path.startsWith(`${parent}/`) ? item.path.slice(parent.length + 1) : item.path;
      await skillRepository.insertSkillFile(skillId, {
        path: itemPath || 'SKILL.md',
        content: data.content,
        contentType: data.contentType,
        size: item.file.size,
      }, tx);
    }
    return skillId;
  });
  return { id, name, files: entries.length };
}

export async function listSkillFiles(skillId: string): Promise<skillRepository.SkillFileListRow[]> {
  return skillRepository.listSkillFiles(skillId);
}

export async function getSkillFile(
  skillId: string,
  rawPath: string | undefined,
): Promise<skillRepository.SkillFileDetailRow> {
  const path = normalizeSkillPath(String(rawPath || ''));
  const row = await skillRepository.findSkillFile(skillId, path);
  if (!row) throw new ApiError(404, 'Skill 文件不存在');
  return row;
}
