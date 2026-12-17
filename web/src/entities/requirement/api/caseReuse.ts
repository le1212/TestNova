/** 生成用例的复用辅助：落库前查重标记（接口失败静默降级，不阻塞生成结果展示）。 */
import { http } from '../../../shared/api/client';
import { CaseTitleDuplicate, GeneratedCase } from '../model/types';

/** 查重命中后的统一提示文案：exact/normalized 是标题重复，similar 是标题不同但内容高度相似 */
export function duplicateHint(item: { duplicate_of?: string | null; duplicate_kind?: string | null; duplicate_similarity?: number | null }): string | null {
  if (!item.duplicate_of) return null;
  if (item.duplicate_kind === 'similar') {
    const percent = Number(item.duplicate_similarity);
    return Number.isFinite(percent) && percent > 0
      ? `与库内已有用例「${item.duplicate_of}」内容高度相似（相似度 ${Math.round(percent * 100)}%），标题不同，请确认是否重复`
      : `与库内已有用例「${item.duplicate_of}」内容高度相似，标题不同，请确认是否重复`;
  }
  return `与库内已有用例「${item.duplicate_of}」标题疑似重复`;
}

/** 生成结果与库内已有用例做查重比对，命中的条目回填 duplicate_of，展示层据此提示「疑似重复」并可跳过导入。 */
export async function markDuplicateCases(projectId: number | undefined, cases: GeneratedCase[]): Promise<GeneratedCase[]> {
  if (!projectId || !cases.length) return cases;
  try {
    const { data } = await http.post<{ duplicates: CaseTitleDuplicate[] }>('/ai/cases-duplicates', { project_id: projectId, cases });
    const marks = new Map<number, CaseTitleDuplicate>(data.duplicates.map((item) => [item.index, item]));
    return cases.map((item, index) => {
      const hit = marks.get(index);
      return hit ? { ...item, duplicate_of: hit.title, duplicate_kind: hit.kind, duplicate_similarity: hit.similarity ?? null } : item;
    });
  } catch {
    return cases;
  }
}
