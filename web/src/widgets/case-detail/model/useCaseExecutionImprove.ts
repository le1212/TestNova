import { useCallback, useEffect, useRef, useState } from 'react';
import { runExecutionImproveDraft } from '../api/caseDetail';
import type { CaseImproveDraft } from '../../../features/case-improve';

interface ExecutionImproveState {
  generating: boolean;
  draft: CaseImproveDraft | null;
}

const EMPTY_STATE: ExecutionImproveState = { generating: false, draft: null };

export function useCaseExecutionImprove(routeId: string | undefined) {
  const [executionImprove, setExecutionImprove] = useState<ExecutionImproveState>(EMPTY_STATE);
  const requestRef = useRef(0);

  const reset = useCallback(() => {
    requestRef.current += 1;
    setExecutionImprove(EMPTY_STATE);
  }, []);

  const generate = useCallback(async (caseId: number, historyId: number) => {
    const requestId = ++requestRef.current;
    setExecutionImprove({ generating: true, draft: null });
    try {
      const response = await runExecutionImproveDraft(caseId, historyId);
      if (requestId !== requestRef.current) return;
      setExecutionImprove({ generating: false, draft: response.data.data as CaseImproveDraft });
    } catch {
      if (requestId !== requestRef.current) return;
      // The shared response interceptor already reports the error.
      setExecutionImprove(EMPTY_STATE);
    }
  }, []);

  useEffect(() => {
    reset();
  }, [routeId, reset]);

  return { executionImprove, generate, reset };
}
