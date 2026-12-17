import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchCaseAutomationScenarios,
  fetchCaseDetail,
} from '../api/caseDetail';

export interface LinkedCaseScenario {
  id: number;
  name: string;
  format: string;
  status: string;
  revision_no: number | null;
  last_result: string | null;
}

export function useCaseDetailData(id: string | undefined) {
  const [detail, setDetail] = useState<any>(null);
  const [linkedScenarios, setLinkedScenarios] = useState<LinkedCaseScenario[] | null>([]);
  const [linkedScenariosFailed, setLinkedScenariosFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadVersion, setLoadVersion] = useState(0);
  const mountedRef = useRef(true);
  const detailRequestRef = useRef(0);
  const linkedScenarioRequestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detailRequestRef.current += 1;
      linkedScenarioRequestRef.current += 1;
    };
  }, []);

  const loadLinkedScenarios = useCallback(async (caseId: number) => {
    const requestId = ++linkedScenarioRequestRef.current;
    try {
      const data = await fetchCaseAutomationScenarios(caseId);
      if (!mountedRef.current || requestId !== linkedScenarioRequestRef.current) return;
      setLinkedScenarios(data || []);
      setLinkedScenariosFailed(false);
    } catch {
      if (!mountedRef.current || requestId !== linkedScenarioRequestRef.current) return;
      // null distinguishes a load failure from a successful empty result.
      setLinkedScenarios(null);
      setLinkedScenariosFailed(true);
    }
  }, []);

  const retryLinkedScenarios = useCallback((caseId: number) => {
    setLinkedScenariosFailed(false);
    void loadLinkedScenarios(caseId);
  }, [loadLinkedScenarios]);

  const load = useCallback(async () => {
    if (!id) return;
    const requestId = ++detailRequestRef.current;
    linkedScenarioRequestRef.current += 1;
    setLoading(true);
    setLinkedScenarios([]);
    setLinkedScenariosFailed(false);
    try {
      const data = await fetchCaseDetail(id);
      if (!mountedRef.current || requestId !== detailRequestRef.current) return;
      setDetail(data);
      setLoadVersion((version) => version + 1);
      void loadLinkedScenarios(data.id);
    } catch {
      if (!mountedRef.current || requestId !== detailRequestRef.current) return;
      setDetail(null);
      // The shared response interceptor already reports the error.
    } finally {
      if (mountedRef.current && requestId === detailRequestRef.current) setLoading(false);
    }
  }, [id, loadLinkedScenarios]);

  useEffect(() => {
    setDetail(null);
    void load();
    return () => {
      detailRequestRef.current += 1;
      linkedScenarioRequestRef.current += 1;
    };
  }, [id, load]);

  const refresh = useCallback(async () => {
    if (!id) return;
    const requestId = ++detailRequestRef.current;
    try {
      const data = await fetchCaseDetail(id);
      if (!mountedRef.current || requestId !== detailRequestRef.current) return;
      setDetail(data);
      setLoadVersion((version) => version + 1);
    } catch {
      // Keep the current detail; the shared response interceptor reports the error.
    } finally {
      if (mountedRef.current && requestId === detailRequestRef.current) setLoading(false);
    }
  }, [id]);

  return {
    detail,
    linkedScenarios,
    linkedScenariosFailed,
    load,
    loadLinkedScenarios,
    loadVersion,
    loading,
    refresh,
    retryLinkedScenarios,
  };
}
