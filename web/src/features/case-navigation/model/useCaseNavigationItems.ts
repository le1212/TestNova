import { useEffect, useState } from 'react';
import { caseFilterQueryParams } from '../../../entities/case';
import { fetchCaseNavItems, type CaseNavItem } from '../api/navigationClient';

interface UseCaseNavigationItemsParams {
  open: boolean;
  projectId: number;
  fromCases: boolean;
  filters: Record<string, any> | null | undefined;
}

export function useCaseNavigationItems({ open, projectId, fromCases, filters }: UseCaseNavigationItemsParams) {
  const [items, setItems] = useState<CaseNavItem[]>([]);
  const [loading, setLoading] = useState(false);
  const filterParams = fromCases ? caseFilterQueryParams(filters) : {};
  const filterKey = JSON.stringify(filterParams);

  useEffect(() => {
    if (!open || !projectId) {
      setItems([]);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    const params: Record<string, unknown> = { project_id: projectId, ...filterParams };
    void fetchCaseNavItems(params)
      .then((data) => {
        if (active) setItems(data || []);
      })
      .catch(() => {
        if (active) setItems([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [open, projectId, fromCases, filterKey]);

  return { items, loading };
}
