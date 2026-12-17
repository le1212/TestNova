/** 业务场景工作台：场景列表数据、选中项与 E2E 未覆盖集合。 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { readScenarios } from '../api/scenario';
import type { RequirementScenario } from '../../../entities/requirement';

export function useScenarioData(input: {
  open: boolean;
  docId: number | null;
  message: { error: (_text: string) => void };
}) {
  const { open, docId, message } = input;
  const [scenarios, setScenarios] = useState<RequirementScenario[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const reload = useCallback(async (selectId?: number | null) => {
    if (!docId) {
      setScenarios([]);
      return;
    }
    const { data } = await readScenarios(docId);
    setScenarios(data);
    setSelectedId((prev) => {
      const target = selectId === undefined ? prev : selectId;
      return target && data.some((s) => s.id === target) ? target : data[0]?.id ?? null;
    });
  }, [docId]);

  useEffect(() => {
    setSelectedId(null);
    if (!open || !docId) return;
    setLoading(true);
    reload()
      .catch((caughtError) => message.error(String((caughtError as Error)?.message || '加载业务场景失败')))
      .finally(() => setLoading(false));
  }, [open, docId, reload, message]);

  const selected = scenarios.find((s) => s.id === selectedId) || null;
  const e2eUncovered = useMemo(
    () => scenarios.filter((scenario) => scenario.linked_count > 0 && !scenario.e2e_covered),
    [scenarios]
  );
  const e2eMainUncovered = useMemo(() => e2eUncovered.filter((scenario) => scenario.kind === 'main'), [e2eUncovered]);

  return {
    scenarios, setScenarios, loading, setLoading, selectedId, setSelectedId,
    reload, selected, e2eUncovered, e2eMainUncovered,
  };
}
