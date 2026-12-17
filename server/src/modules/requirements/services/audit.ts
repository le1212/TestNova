/**
 * 需求导入质量体检（第 0 层）：确定性 lint 规则，不依赖 AI、零 token 成本。
 * 只做「识别 + 证据 + 建议」，不改数据；纠偏由人工确认的补丁计划另行处理。
 *
 * 规则刻意贴合 parseMarkdownRequirements 的解析特征：
 * - 「## 章节无 ### 子节点时会自己变成需求点，且 category 为空」→ 章节伪需求点；
 * - 跨章节引用（详见附录 A / 待补充）规则解析器无法跟进 → 内容缺失。
 */

import { now } from '../../../db.js';
import { findRequirementRowAsync } from '../repositories/requirements.js';
import { listRequirementPointsFullAsync } from '../repositories/pointQueries.js';

export type IssueSeverity = 'high' | 'medium' | 'low';

export type QualityIssueType =
  | 'pseudo_point'
  | 'dangling_reference'
  | 'too_short'
  | 'multi_rule'
  | 'category_missing'
  | 'duplicate_title'
  | 'priority_default';

export interface AuditInputPoint {
  id: number;
  title: string;
  description: string;
  priority: string;
  category: string;
}

export interface QualityIssue {
  point_id: number | null;
  point_title: string;
  type: QualityIssueType;
  severity: IssueSeverity;
  message: string;
  evidence: string;
  suggestion: string;
}

export interface AuditReport {
  total: number;
  issue_count: number;
  flagged_points: number;
  score: number;
  by_severity: { high: number; medium: number; low: number };
  by_type: Record<string, number>;
  issues: QualityIssue[];
}

const SEVERITY_RANK: Record<IssueSeverity, number> = { high: 0, medium: 1, low: 2 };

/** 章节式标题：中文序号、「第 X 章/节」、附录。纯数字编号（3.1 / 3.1.2）是合法需求点编号，不在此列。 */
const CHAPTER_TITLE = /^(?:[一二三四五六七八九十]{1,3}\s*、|第\s*[一二三四五六七八九十百\d]+\s*[章节篇部分]|附录\s*[一二三四五六七八九十A-Za-z\d]?)/;
/** 跨章节引用 / 占位话术：规则解析器无法跟进这些引用，内容实际缺失。 */
const REFERENCE = /(详见|参见|见附录|见附件|待补充|待定|TBD|后续补充|另行通知|暂未明确|暂未提供)/i;
/** 文档说明/附录类章节标题（全词匹配去编号后的标题）：是文档元信息而非可验证的需求行为。
 *  全词匹配避免「支持查看版本记录」「报表图例配置」这类真实功能被误伤。 */
const META_TITLE = /^(?:使用说明|阅读指南|阅读说明|文档说明|文档结构(?:与来源)?|版本(?:与冲突裁决|记录|说明|历史)?|修订历史|标记含义|标记说明|图例说明?|完整目录|目录|需求来源(?:与相关文档)?|相关文档|参考文档|引用文档|待确认事项(?:与需求缺口)?|需求缺口|开放问题|遗留问题|术语表|名词解释)$/;

/** 去掉编号与「附录 X」前缀后判断是否说明类章节，供体检伪点识别与纠偏删除建议共用。 */
export function isMetaPointTitle(title: string): boolean {
  const stripped = normalizePointTitle(String(title || '').replace(/^附录\s*[A-Za-z\d]?\s*/i, ''));
  return META_TITLE.test(stripped);
}

const clip = (text: string, max = 60) => {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/** 去掉标题编号与分隔符：'3.2 点单'、'第一步：账号密码验证' 与 '点单'/'账号密码验证' 归一化为同一键，
 *  供重复检测与纠偏计划的 AI 结果匹配共用。 */
export function normalizePointTitle(title: string): string {
  return String(title || '')
    .replace(/^第\s*[一二三四五六七八九十百\d]+\s*[步阶段部分]\s*[：:、.．-]?\s*/, '')
    .replace(/^[（(]?[一二三四五六七八九十\d]+[）)、.．]\s*/, '')
    .replace(/^\d+(?:\.\d+)*\s*/, '')
    .replace(/[\s\-—_·：:、，,]/g, '')
    .trim();
}

function sentenceCount(description: string): number {
  return description.split(/[。！？!?]/).filter((part) => part.trim().length >= 6).length;
}

function buildIssue(point: AuditInputPoint, partial: Omit<QualityIssue, 'point_id' | 'point_title'>): QualityIssue {
  return { point_id: point.id, point_title: point.title, ...partial };
}

/** 对单份需求文档的需求点集合做体检，返回按严重度排序的问题清单与汇总。 */
export function auditRequirementPoints(points: AuditInputPoint[]): AuditReport {
  const issues: QualityIssue[] = [];

  for (const point of points) {
    const title = String(point.title || '').trim();
    const description = String(point.description || '').trim();
    const descriptionLength = description.length;

    const metaTitle = isMetaPointTitle(title);
    if (CHAPTER_TITLE.test(title) || metaTitle) {
      issues.push(buildIssue(point, {
        type: 'pseudo_point',
        severity: 'high',
        message: metaTitle ? '文档说明/附录类章节被当成了需求点' : '章节标题被当成了需求点',
        evidence: `标题「${clip(title, 30)}」，未分类，描述 ${descriptionLength} 字`,
        suggestion: '合并进其子需求点，或改写为可验证的功能点（如「支持 X」）',
      }));
      continue;
    }

    if (REFERENCE.test(description)) {
      const severity: IssueSeverity = descriptionLength < 60 ? 'high' : descriptionLength < 200 ? 'medium' : 'low';
      issues.push(buildIssue(point, {
        type: 'dangling_reference',
        severity,
        message: descriptionLength < 60 ? '描述只有一句引用，内容实际缺失' : '描述引用了其他章节，检索可能拿不到被引用的内容',
        evidence: `「${clip(description)}」`,
        suggestion: '从原文对应章节把规则补进描述，引用本身保留为出处',
      }));
      continue;
    }

    if (descriptionLength > 0 && descriptionLength < 20) {
      issues.push(buildIssue(point, {
        type: 'too_short',
        severity: 'medium',
        message: '描述过短，不足以设计用例',
        evidence: `描述仅 ${descriptionLength} 字：「${clip(description, 30)}」`,
        suggestion: '补充行为、规则与边界条件',
      }));
      continue;
    }

    // 分号天然是规则边界：≥3 个分号即 4 条以上规则；没有分号的长描述按句子数判断
    const semicolons = (description.match(/；/g) || []).length;
    if (semicolons >= 3 || (descriptionLength >= 120 && sentenceCount(description) >= 6)) {
      issues.push(buildIssue(point, {
        type: 'multi_rule',
        severity: 'medium',
        message: '一条需求点包含多条独立规则',
        evidence: `描述 ${descriptionLength} 字，含 ${Math.max(semicolons + 1, sentenceCount(description))} 个规则断句`,
        suggestion: '按规则拆成多条需求点，便于逐条覆盖与执行',
      }));
      continue;
    }

    if (!String(point.category || '').trim()) {
      issues.push(buildIssue(point, {
        type: 'category_missing',
        severity: 'medium',
        message: '需求点未分类',
        evidence: 'category 为空，无法参与分类导航与筛选',
        suggestion: '归入业务分类（如「登录 / 订单」）',
      }));
    }
  }

  // 疑似重复：同文档内去掉编号后同名
  const byNormalized = new Map<string, AuditInputPoint[]>();
  for (const point of points) {
    const key = normalizePointTitle(point.title);
    if (!key) continue;
    const group = byNormalized.get(key) || [];
    group.push(point);
    byNormalized.set(key, group);
  }
  for (const group of byNormalized.values()) {
    if (group.length < 2) continue;
    for (const point of group) {
      issues.push(buildIssue(point, {
        type: 'duplicate_title',
        severity: 'medium',
        message: `存在 ${group.length} 条去掉编号后同名的需求点`,
        evidence: `同名：${group.map((item) => clip(item.title, 24)).join('、')}`,
        suggestion: '合并重复项，或改名以区分差异',
      }));
    }
  }

  // 文档级：优先级几乎全是解析默认值 P2
  const p2Count = points.filter((point) => (point.priority || 'P2') === 'P2').length;
  if (points.length >= 10 && p2Count / points.length >= 0.9) {
    issues.push({
      point_id: null,
      point_title: '',
      type: 'priority_default',
      severity: 'low',
      message: `${p2Count} 个需求点（${Math.round((p2Count / points.length) * 100)}%）优先级为默认 P2`,
      evidence: '导入解析不会提取优先级，P2 几乎全部来自默认值',
      suggestion: '按业务重要性与风险批量校准优先级',
    });
  }

  const bySeverity = { high: 0, medium: 0, low: 0 };
  const byType: Record<string, number> = {};
  for (const issue of issues) {
    bySeverity[issue.severity] += 1;
    byType[issue.type] = (byType[issue.type] || 0) + 1;
  }
  const flaggedPoints = new Set(issues.filter((issue) => issue.point_id !== null).map((issue) => issue.point_id)).size;
  const score = Math.max(0, Math.min(100, 100 - bySeverity.high * 8 - bySeverity.medium * 3 - bySeverity.low));

  issues.sort((a, b) =>
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    || a.type.localeCompare(b.type)
    || (a.point_id || 0) - (b.point_id || 0));

  return {
    total: points.length,
    issue_count: issues.length,
    flagged_points: flaggedPoints,
    score,
    by_severity: bySeverity,
    by_type: byType,
    issues,
  };
}


/** 文档级体检：读取需求点并产出确定性报告；文档不存在返回 null（路由输出 404）。 */
export async function auditRequirementDocument(requirementId: number) {
  const doc = await findRequirementRowAsync(requirementId);
  if (!doc) return null;
  const points = await listRequirementPointsFullAsync(requirementId) as any[];
  return {
    requirement_id: Number(doc.id),
    name: doc.name,
    checked_at: now(),
    report: auditRequirementPoints(points as AuditInputPoint[]),
  };
}
