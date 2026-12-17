/**
 * AI 回填草稿的动作集合：拉取待审核列表、跳到对应用例、单条/批量应用与拒绝。
 *
 * 从 useExecutionActions 拆出（AGENTS §2.11 单文件 600 行上限）：批量审核让动作文件超限，
 * 且回填审核本身就是独立变更原因（草稿生命周期），单独成 hook 便于测试与复用。
 */
import { useCallback, useEffect } from 'react';
import * as workbenchClient from '../api/workbenchClient';
import { errorText } from '../../../shared/lib/errorText';

interface BackfillMessage {
  success: (text: string) => void;
  error: (text: string) => void;
  warning: (text: string) => void;
}

export interface BackfillActionDeps {
  roundId: string | number | undefined;
  cases: any[];
  goTo: (index: number) => void | Promise<void>;
  load: () => Promise<void>;
  message: BackfillMessage;
  setBackfillDrafts: (value: any[]) => void;
  setBackfillBusyId: (value: number | null) => void;
  setBackfillBulkBusy: (value: 'apply' | 'reject' | null) => void;
}

export function useBackfillActions({
  roundId,
  cases,
  goTo,
  load,
  message,
  setBackfillDrafts,
  setBackfillBusyId,
  setBackfillBulkBusy,
}: BackfillActionDeps) {
  /** 拉取本轮待审核的 AI 回填草稿（已应用/已拒绝不展示，保持卡片聚焦待办）。 */
  const loadBackfillDrafts = useCallback(async () => {
    try {
      const { data } = await workbenchClient.listBackfillDrafts(Number(roundId));
      setBackfillDrafts(Array.isArray(data.drafts) ? data.drafts : []);
    } catch {
      setBackfillDrafts([]);
    }
  }, [roundId]);

  useEffect(() => { void loadBackfillDrafts(); }, [loadBackfillDrafts]);

  const jumpToDraftCase = (draftItem: any) => {
    const index = cases.findIndex(
      (item: any) => Number(item.id) === Number(draftItem.case_id) && (item.endpoint_id ?? 0) === Number(draftItem.endpoint_id),
    );
    if (index >= 0) void goTo(index);
  };

  /** 应用草稿：带上草稿对应的执行版本号做并发冲突校验，落库后同步刷新本轮数据。 */
  const applyBackfillDraft = async (draftItem: any) => {
    setBackfillBusyId(draftItem.id);
    try {
      await workbenchClient.applyBackfillDraft(draftItem.id, draftItem.current_version_no ?? undefined);
      message.success('已应用，执行结果已更新');
      await Promise.all([load(), loadBackfillDrafts()]);
    } catch (error: any) {
      message.error(errorText(error, '应用失败，请刷新后重试'));
      void loadBackfillDrafts();
    } finally {
      setBackfillBusyId(null);
    }
  };

  const rejectBackfillDraft = async (draftItem: any) => {
    setBackfillBusyId(draftItem.id);
    try {
      await workbenchClient.rejectBackfillDraft(draftItem.id);
      message.success('已拒绝该回填建议');
      void loadBackfillDrafts();
    } catch (error: any) {
      message.error(errorText(error, '拒绝失败，请刷新后重试'));
      void loadBackfillDrafts();
    } finally {
      setBackfillBusyId(null);
    }
  };

  /** 批量审核：一次处理本轮全部待审核草稿；单条失败由服务端逐条回报，不影响已成功的条目。 */
  const applyAllBackfillDrafts = async () => {
    setBackfillBulkBusy('apply');
    try {
      const { data } = await workbenchClient.applyPendingBackfillDrafts(Number(roundId));
      const failed = Array.isArray(data.failed) ? data.failed.length : 0;
      if (failed) message.warning(`已应用 ${data.applied} 条，失败 ${failed} 条${data.failed[0]?.message ? `：${data.failed[0].message}` : ''}`);
      else message.success(`已应用 ${data.applied} 条回填建议`);
      await Promise.all([load(), loadBackfillDrafts()]);
    } catch (error: any) {
      message.error(errorText(error, '批量应用失败，请刷新后重试'));
      void loadBackfillDrafts();
    } finally {
      setBackfillBulkBusy(null);
    }
  };

  const rejectAllBackfillDrafts = async () => {
    setBackfillBulkBusy('reject');
    try {
      const { data } = await workbenchClient.rejectPendingBackfillDrafts(Number(roundId), '批量拒绝');
      const failed = Array.isArray(data.failed) ? data.failed.length : 0;
      if (failed) message.warning(`已拒绝 ${data.rejected} 条，失败 ${failed} 条${data.failed[0]?.message ? `：${data.failed[0].message}` : ''}`);
      else message.success(`已拒绝 ${data.rejected} 条回填建议`);
      void loadBackfillDrafts();
    } catch (error: any) {
      message.error(errorText(error, '批量拒绝失败，请刷新后重试'));
      void loadBackfillDrafts();
    } finally {
      setBackfillBulkBusy(null);
    }
  };

  return {
    loadBackfillDrafts,
    jumpToDraftCase,
    applyBackfillDraft,
    rejectBackfillDraft,
    applyAllBackfillDrafts,
    rejectAllBackfillDrafts,
  };
}
