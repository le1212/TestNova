/** 覆盖对账 AI 结果的解析与规范化（纯函数，无 IO）。 */

export interface AiPointMapping {
  segment_no: number;
  point_id: number | null;
  verdict: 'covered' | 'uncovered' | 'non_testable';
  reason: string;
}

export function normalizeAiVerdict(raw: unknown): 'covered' | 'uncovered' | 'non_testable' | '' {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  if (/^covered|已覆盖|有测试点/.test(value)) return 'covered';
  if (/non_testable|非测试|背景|无需|不适用/.test(value)) return 'non_testable';
  if (/^uncovered|未覆盖|遗漏|缺失|未提取|未归属/.test(value)) return 'uncovered';
  return '';
}

function parsePointId(raw: unknown): number {
  const value = Number(raw);
  if (Number.isInteger(value) && value > 0) return value;
  const digits = String(raw ?? '').match(/\d+/);
  return digits ? Number(digits[0]) : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseAiPointMappings(result: unknown, knownPointIds: Set<number>, segmentCount: number): AiPointMapping[] {
  let rawMappings: unknown = (result as any)?.mappings;
  if (!Array.isArray(rawMappings) && isRecord(result)) {
    const entries = Object.entries(result).filter(([key]) => /^\d+$/.test(key));
    if (entries.length && entries.length >= Object.keys(result).length * 0.8) {
      rawMappings = entries.map(([key, value]) => ({ ...(value as object), segment_no: Number(key) }));
    }
  }
  if (!Array.isArray(rawMappings)) return [];
  const mappings: AiPointMapping[] = [];
  for (const raw of rawMappings) {
    const segmentNo = Number(raw?.segment_no ?? raw?.no ?? raw?.index);
    if (!Number.isInteger(segmentNo) || segmentNo < 1 || segmentNo > segmentCount) continue;
    const pointId = parsePointId(raw?.point_id ?? raw?.requirement_point_id ?? (Array.isArray(raw?.point_ids) ? raw.point_ids[0] : 0));
    const validPointId = pointId > 0 && knownPointIds.has(pointId) ? pointId : null;
    const verdict = normalizeAiVerdict(raw?.verdict ?? raw?.status ?? raw?.mapping ?? raw?.result ?? raw?.coverage);
    const resolvedVerdict = validPointId ? 'covered' : verdict === 'non_testable' ? 'non_testable' : 'uncovered';
    mappings.push({
      segment_no: segmentNo,
      point_id: resolvedVerdict === 'covered' ? validPointId : null,
      verdict: resolvedVerdict,
      reason: String(raw?.reason ?? raw?.note ?? '').trim().slice(0, 120),
    });
  }
  return mappings;
}

/** 把 AI 归属结果应用到批次；返回本批新增的「点内待确认」条数。 */
