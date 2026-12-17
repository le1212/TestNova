/** 缺陷文本粘贴解析：把复制来的结构化缺陷报告识别为新建缺陷表单字段，机制与用例粘贴解析一致。 */
import { stripStepIndex } from '../../case';
import { BROWSER_OPTIONS, DEVICE_OPTIONS, OS_OPTIONS } from '../config/options';

export interface PastedDefectFields {
  title?: string;
  description?: string;
  /** 已映射为表单枚举值 critical/high/medium/low */
  severity?: string;
  priority?: string;
  /** 已映射为表单枚举值 functional/ui/performance/security/compatibility/data/other */
  defect_type?: string;
  /** 模块 / 人员 / 版本保留名称，由表单侧映射为 id */
  module?: string;
  assignee?: string;
  verifier?: string;
  found_in_version?: string;
  labels?: string[];
  environment?: string;
  /** 已匹配环境选项 value；匹配不到不填 */
  os?: string;
  browser?: string;
  device?: string;
  build_version?: string;
  precondition?: string;
  test_data?: string;
  steps?: string;
  expected?: string;
  actual?: string;
  remark?: string;
}

export interface ParsedDefectText {
  fields: PastedDefectFields;
  matched: string[];
  heading: boolean;
}

const SEVERITY_RULES: Array<{ value: string; keywords: string[] }> = [
  { value: 'critical', keywords: ['致命', 'critical', '崩溃', 'crash', '阻断', 'blocker', '宕机', '白屏'] },
  { value: 'high', keywords: ['严重', 'high', 'major', '重要'] },
  { value: 'medium', keywords: ['一般', 'medium', '中等', '普通'] },
  { value: 'low', keywords: ['轻微', 'low', 'minor', '次要', '建议', '优化'] },
];

const TYPE_RULES: Array<{ value: string; keywords: string[] }> = [
  { value: 'performance', keywords: ['性能', '压测', '负载', '卡顿', '缓慢'] },
  { value: 'security', keywords: ['安全', '渗透', '越权', '注入'] },
  { value: 'compatibility', keywords: ['兼容'] },
  { value: 'data', keywords: ['数据'] },
  { value: 'ui', keywords: ['界面', 'ui', '样式', '错位', '显示'] },
  { value: 'functional', keywords: ['功能', '逻辑', 'functional'] },
  { value: 'other', keywords: ['其他', '其它', 'other'] },
];

const LABEL_FIELDS: Array<{ label: string; aliases: string[]; field: keyof PastedDefectFields; block?: boolean }> = [
  { label: '缺陷标题', aliases: ['标题', '问题标题'], field: 'title' },
  { label: '问题描述', aliases: ['问题说明', '问题摘要', '描述'], field: 'description', block: true },
  { label: '严重程度', aliases: ['严重度', '严重级别', '严重性'], field: 'severity' },
  { label: '优先级', aliases: ['级别'], field: 'priority' },
  { label: '缺陷类型', aliases: ['问题类型', '类型'], field: 'defect_type' },
  { label: '所属模块', aliases: ['模块路径', '模块'], field: 'module' },
  { label: '复现步骤', aliases: ['重现步骤', '操作步骤', '步骤'], field: 'steps', block: true },
  { label: '预期结果', aliases: ['预期'], field: 'expected', block: true },
  { label: '实际结果', aliases: ['实际'], field: 'actual', block: true },
  { label: '前置条件', aliases: ['前置'], field: 'precondition', block: true },
  { label: '测试数据', aliases: ['数据准备'], field: 'test_data', block: true },
  { label: '环境', aliases: ['环境地址', '测试环境', '环境集群'], field: 'environment' },
  { label: '操作系统', aliases: ['系统', 'os'], field: 'os' },
  { label: '浏览器', aliases: ['浏览器/客户端', '客户端'], field: 'browser' },
  { label: '设备', aliases: [], field: 'device' },
  { label: '构建版本', aliases: ['版本号'], field: 'build_version' },
  { label: '发现版本', aliases: ['发现于版本'], field: 'found_in_version' },
  { label: '负责人', aliases: ['处理人', '指派给', '指派'], field: 'assignee' },
  { label: '验证人', aliases: [], field: 'verifier' },
  { label: '标签', aliases: [], field: 'labels' },
  { label: '备注', aliases: ['说明'], field: 'remark', block: true },
];

/** 长别名在前；【】/[] 装饰可省略冒号，兼容 Jira 等系统的【标签】风格。 */
const labelPattern = LABEL_FIELDS.flatMap((item) => [item.label, ...item.aliases]).sort((a, b) => b.length - a.length).join('|');
const LABEL_RE = new RegExp(`^\\s*(?:#{1,6}\\s*)?(?:\\*\\*\\s*)?[【\\[]?\\s*(${labelPattern})\\s*[】\\]]?\\s*(?:\\*\\*)?\\s*([:：])\\s*(.*)$`);
const LABEL_LINE_RE = new RegExp(`^\\s*(?:#{1,6}\\s*)?(?:\\*\\*\\s*)?[【\\[]?\\s*(${labelPattern})\\s*[】\\]]?\\s*(?:\\*\\*)?\\s*[:：]?\\s*$`);
/** 【标签】值 形式（成对括号本身即强信号，允许无冒号），兼容 Jira 等系统的缺陷导出风格 */
const LABEL_BRACKET_RE = new RegExp(`^\\s*[【\\[]\\s*(${labelPattern})\\s*[】\\]]\\s*(.*)$`);
const HEADING_RE = /^\s*#{1,6}\s*缺陷(?:编号)?\s*[:：]?\s*(.*)$/;
const DEFECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]*\d$/;
const BARE_HEADING_RE = /^\s*#{1,6}\s*(\S.*)$/;

function fieldOfLabel(label: string) {
  return LABEL_FIELDS.find((item) => item.label === label || item.aliases.includes(label));
}

function matchEnum(rules: Array<{ value: string; keywords: string[] }>, text: string): string | undefined {
  const lower = text.toLowerCase();
  return rules.find((rule) => rule.keywords.some((keyword) => lower.includes(keyword)))?.value;
}

/** 环境选项模糊匹配：归一化后互相包含（"win10"/"Windows 11"/"微信" → 选项 value）；匹配不到不填。 */
function matchEnvOption(options: Array<{ value: string; label: string }>, text: string): string | undefined {
  const token = text.replace(/\s+/g, '').toLowerCase();
  if (!token) return undefined;
  const hit = options.find((option) => {
    const label = option.label.replace(/\s+/g, '').toLowerCase();
    const value = option.value.replace(/_/g, '').toLowerCase();
    return label === token || value === token
      || (token.length >= 2 && (label.includes(token) || token.includes(label) || value.includes(token)));
  });
  return hit?.value;
}

function assign(fields: PastedDefectFields, field: keyof PastedDefectFields, rawValue: string) {
  const value = rawValue.trim().replace(/^[#*]+\s*/, '');
  if (!value) return;
  if (field === 'severity') { fields.severity = matchEnum(SEVERITY_RULES, value); return; }
  if (field === 'defect_type') { fields.defect_type = matchEnum(TYPE_RULES, value); return; }
  if (field === 'priority') { fields.priority = value.toUpperCase().match(/P[0-3]/)?.[0]; return; }
  if (field === 'os') { fields.os = matchEnvOption(OS_OPTIONS, value); return; }
  if (field === 'browser') { fields.browser = matchEnvOption(BROWSER_OPTIONS, value); return; }
  if (field === 'device') { fields.device = matchEnvOption(DEVICE_OPTIONS, value); return; }
  if (field === 'labels') { fields.labels = value.split(/[、,，;；]/).map((item) => item.trim().replace(/^[#*]+/, '')).filter(Boolean); return; }
  (fields as any)[field] = value;
}

/** 解析粘贴的缺陷文本；识别不到字段时 matched 为空数组。 */
export function parseDefectText(text: string): ParsedDefectText {
  const fields: PastedDefectFields = {};
  const matched: string[] = [];
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let heading = false;
  let bareTitle: string | null = null;
  let block: { field: keyof PastedDefectFields; label: string; lines: string[] } | null = null;

  const flushBlock = () => {
    if (!block) return;
    const value = block.lines.map((line) => line.trim()).filter(Boolean).join('\n');
    if (value) {
      (fields as any)[block.field] = block.field === 'steps'
        ? value.split('\n').map((line) => stripStepIndex(line)).filter(Boolean).join('\n')
        : value;
      matched.push(block.label);
    }
    block = null;
  };

  const applyHeadingRest = (rest: string) => {
    if (!rest) return;
    const idHit = rest.match(/^(\S+)\s+(.+)$/);
    if (idHit && DEFECT_ID_RE.test(idHit[1])) {
      fields.title = idHit[2].trim();
    } else {
      fields.title = rest;
    }
    matched.push('缺陷标题');
  };

  for (const line of lines) {
    const headingHit = line.match(HEADING_RE);
    if (headingHit) {
      flushBlock();
      heading = true;
      applyHeadingRest(headingHit[1].trim());
      continue;
    }
    const bracketHit = line.match(LABEL_BRACKET_RE);
    if (bracketHit) {
      const def = fieldOfLabel(bracketHit[1]);
      if (def) {
        const rest = bracketHit[2].trim();
        if (def.block && !rest) {
          flushBlock();
          block = { field: def.field, label: def.label, lines: [] };
        } else if (rest) {
          flushBlock();
          assign(fields, def.field, rest);
          matched.push(def.label);
        }
        continue;
      }
    }
    const inlineHit = line.match(LABEL_RE);
    const inlineDef = inlineHit ? fieldOfLabel(inlineHit[1]) : null;
    const inlineValue = inlineHit ? inlineHit[3].trim() : '';
    if (inlineDef && inlineValue) {
      flushBlock();
      assign(fields, inlineDef.field, inlineValue);
      matched.push(inlineDef.label);
      continue;
    }
    // 带冒号但值为空或整行只有标签的，按块开始处理（仅块字段）
    const lineOnlyHit = line.match(LABEL_LINE_RE);
    if (lineOnlyHit) {
      const def = fieldOfLabel(lineOnlyHit[1]);
      if (def?.block) {
        flushBlock();
        block = { field: def.field, label: def.label, lines: [] };
        continue;
      }
    }
    const bareHit = line.match(BARE_HEADING_RE);
    if (bareHit && !block) {
      const rest = bareHit[1].trim();
      const idHit = rest.match(/^(\S+)\s+(.+)$/);
      if (idHit && DEFECT_ID_RE.test(idHit[1])) {
        flushBlock();
        heading = true;
        applyHeadingRest(rest);
        continue;
      }
      // 裸标题只取首个候选：正文命中 ≥2 个字段佐证后才采信
      if (!bareTitle && !fields.title && matched.length === 0) bareTitle = rest;
      continue;
    }
    if (block) block.lines.push(line);
  }
  flushBlock();
  if (!fields.title && bareTitle && matched.length >= 2) {
    fields.title = bareTitle;
    matched.push('缺陷标题');
  }
  return { fields, matched: [...new Set(matched)], heading };
}

/** 是否为值得拦截回填的结构化缺陷文本（标题行或至少命中 2 个字段）。 */
export function looksLikeStructuredDefect(text: string): boolean {
  const parsed = parseDefectText(text);
  return parsed.heading || parsed.matched.length >= 2;
}

/** 从 AI 回复里提取缺陷字段 JSON（支持 ```json 围栏或裸对象）；严重度/类型/环境走同一套模糊映射。 */
export function extractDefectJson(reply: string): PastedDefectFields | null {
  if (!reply) return null;
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], reply.match(/\{[\s\S]*\}/)?.[0]];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const raw: unknown = JSON.parse(candidate.trim());
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const source = raw as Record<string, unknown>;
      const fields: PastedDefectFields = {};
      const pick = (...keys: string[]): string => {
        for (const key of keys) {
          const value = source[key];
          if (typeof value === 'string' && value.trim()) return value.trim();
        }
        return '';
      };
      const setMapped = (key: 'severity' | 'defect_type', rawValue: string) => {
        const mapped = matchEnum(key === 'severity' ? SEVERITY_RULES : TYPE_RULES, rawValue);
        if (mapped) (fields as any)[key] = mapped;
      };
      if (pick('title')) fields.title = pick('title');
      if (pick('description', '描述')) fields.description = pick('description', '描述');
      if (pick('severity', '严重程度', '严重度')) setMapped('severity', pick('severity', '严重程度', '严重度'));
      const priority = pick('priority', '优先级').match(/P[0-3]/i)?.[0];
      if (priority) fields.priority = priority.toUpperCase();
      if (pick('defect_type', 'type', '类型')) setMapped('defect_type', pick('defect_type', 'type', '类型'));
      if (pick('module', 'module_path', 'modulePath', '所属模块')) fields.module = pick('module', 'module_path', 'modulePath', '所属模块');
      if (pick('assignee', '负责人', '处理人')) fields.assignee = pick('assignee', '负责人', '处理人');
      if (pick('verifier', '验证人')) fields.verifier = pick('verifier', '验证人');
      if (pick('found_in_version', 'found_in', '发现版本')) fields.found_in_version = pick('found_in_version', 'found_in', '发现版本');
      if (Array.isArray(source.labels)) assign(fields, 'labels', (source.labels as unknown[]).map(String).join('、'));
      if (pick('environment', '环境地址')) fields.environment = pick('environment', '环境地址');
      if (pick('os', '操作系统')) fields.os = matchEnvOption(OS_OPTIONS, pick('os', '操作系统'));
      if (pick('browser', '浏览器')) fields.browser = matchEnvOption(BROWSER_OPTIONS, pick('browser', '浏览器'));
      if (pick('device', '设备')) fields.device = matchEnvOption(DEVICE_OPTIONS, pick('device', '设备'));
      if (pick('build_version', '构建版本')) fields.build_version = pick('build_version', '构建版本');
      if (pick('precondition', '前置条件')) fields.precondition = pick('precondition', '前置条件');
      if (pick('test_data', '测试数据')) fields.test_data = pick('test_data', '测试数据');
      const steps = Array.isArray(source.steps) ? (source.steps as unknown[]).map(String) : [];
      if (steps.length) fields.steps = steps.map((item) => stripStepIndex(item)).filter(Boolean).join('\n');
      if (pick('expected', '预期结果')) fields.expected = pick('expected', '预期结果');
      if (pick('actual', '实际结果')) fields.actual = pick('actual', '实际结果');
      if (pick('remark', '备注')) fields.remark = pick('remark', '备注');
      if (Object.keys(fields).filter((key) => (fields as any)[key] !== undefined).length) return fields;
    } catch { /* 下一个候选 */ }
  }
  return null;
}
