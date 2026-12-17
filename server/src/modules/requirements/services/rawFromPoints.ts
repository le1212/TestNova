/**
 * 由需求点合成可阅读原文（服务端唯一实现）。
 *
 * 背景：手动创建的需求文档没有原文，「查看原文 / 原文定位 / 批注」全部依赖原文；
 * 用已录入的需求点按确定性规则合成一份，让阅读器不再依赖导入。内容完全来自需求点
 * 本身（标题 → 章节标题，描述 → 章节正文，需求概述 → 导语），不经过任何 AI 或改写。
 *
 * 两点设计约束：
 * 1. 不经过 applyRequirementOutline：生成结果自带 Markdown 标题，再过整理规则反而会把
 *    描述里的编号行（如「1. 打开登录页」）按家族佐证误升为章节标题，破坏「一个需求点
 *    一个章节」的结构。阅读器按标题归一化匹配需求点，`## 标题` 与需求点标题一致即联动成立。
 * 2. 确定性：同一份需求数据重复生成结果逐字节相同（调用方负责只在无原文时生成一次，
 *    这里保证不引入时间戳等不稳定因素）。
 */

export interface RawFromPointsResult {
  /** 合成原文（Markdown）；没有可用于生成章节的需求点时为空串 */
  text: string;
  /** 实际生成章节数 = 标题非空的需求点数（阅读器按标题匹配，空标题生成不出有效章节） */
  section_count: number;
}

/**
 * 合成规则：导语为需求概述（可为空）；每个需求点一节，标题与描述各自去掉首尾空白，
 * 空描述只保留标题行。块间统一空一行，保证 Markdown 段落解析正确。
 * 没有任何可用需求点时返回空串：只有导语的原文没有章节结构，调用方应拒绝生成。
 */
export function buildRawFromPoints(
  doc: { description?: string | null },
  points: Array<{ title: string; description: string | null }>
): RawFromPointsResult {
  const blocks: string[] = [];
  let sectionCount = 0;
  for (const point of points) {
    const title = String(point.title || '').trim();
    if (!title) continue;
    sectionCount += 1;
    blocks.push(`## ${title}`);
    const body = String(point.description || '').trim();
    if (body) blocks.push(body);
  }
  if (!sectionCount) return { text: '', section_count: 0 };
  const lead = String(doc.description || '').trim();
  if (lead) blocks.unshift(lead);
  return { text: blocks.join('\n\n'), section_count: sectionCount };
}
