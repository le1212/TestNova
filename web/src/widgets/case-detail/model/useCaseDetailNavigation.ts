import { useEffect, useState } from 'react';
import { caseFilterQueryParams } from '../../../entities/case';
import { fetchAdjacentCaseId } from '../api/caseDetail';

interface UseCaseDetailNavigationParams {
  id: string | undefined;
  detail: { id: number; project_id: number } | null;
  fromCases: boolean;
  filters: Record<string, any> | null | undefined;
  refreshKey: number;
}

export function useCaseDetailNavigation({ id, detail, fromCases, filters, refreshKey }: UseCaseDetailNavigationParams) {
  const [caseIds, setCaseIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const filterParams = caseFilterQueryParams(filters);
  const filterKey = JSON.stringify(filterParams);

  useEffect(() => {
    const currentId = Number(id);
    if (!id || !detail || detail.id !== currentId) {
      setCaseIds([]);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    const params: Record<string, unknown> = { project_id: detail.project_id };
    if (fromCases) Object.assign(params, filterParams);
    void fetchAdjacentCaseId(id, params)
      .then((data) => {
        if (active) setCaseIds(Array.isArray(data.ids) ? data.ids.map(Number) : []);
      })
      .catch(() => {
        if (active) setCaseIds([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [id, detail?.id, detail?.project_id, fromCases, filterKey, refreshKey]);

  return { caseIds, loading };
}
