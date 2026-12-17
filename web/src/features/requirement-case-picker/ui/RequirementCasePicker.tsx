/**
 * 需求点关联用例：从用例库挑选已有用例批量挂到当前需求点。
 * 默认只挂未关联用例；已关联其他需求点的用例需打开「允许改挂」并二次确认，
 * 避免从用例库挑选时静默夺走其他需求点的追溯关系。
 */
import { useCallback, useEffect, useState } from 'react';
import { App as AntApp } from 'antd';
import { errorText } from '../../../shared/lib/errorText';
import { CaseLibraryPicker } from '../../case-picker';
import type { RequirementPoint } from '../../../entities/requirement';
import { linkPointCases, listPointCaseRows, type LinkCasesResult } from '../../../entities/requirement';

interface Props {
  open: boolean;
  projectId?: number;
  point: RequirementPoint | null;
  /** 调用方已加载的「本点已关联用例」id：服务端回读到达前的即时快照 */
  targetIds: number[];
  onClose: () => void;
  onLinked: () => void | Promise<void>;
}

function resultText(result: LinkCasesResult): string {
  const parts: string[] = [];
  if (result.linked) parts.push(`新关联 ${result.linked} 条`);
  if (result.relinked) parts.push(`改挂 ${result.relinked} 条`);
  if (result.skipped) parts.push(`跳过 ${result.skipped} 条已关联其他需求点`);
  if (result.unchanged) parts.push(`${result.unchanged} 条已在本点`);
  if (result.invalid) parts.push(`${result.invalid} 条无效（已删除或不存在）`);
  return parts.join('，');
}

export default function RequirementCasePicker({ open, projectId, point, targetIds, onClose, onLinked }: Props) {
  const { message, modal } = AntApp.useApp();
  const [relink, setRelink] = useState(false);
  const [serverTargetIds, setServerTargetIds] = useState<number[] | null>(null);

  const loadLinkedIds = useCallback(async (pointId: number) => {
    try {
      const { data } = await listPointCaseRows(pointId);
      setServerTargetIds((Array.isArray(data) ? data : []).map((row: any) => Number(row.id)));
    } catch {
      // 回读失败时保留调用方快照，不阻塞关联
    }
  }, []);

  useEffect(() => {
    if (!open || !point) {
      setServerTargetIds(null);
      return;
    }
    setRelink(false);
    setServerTargetIds(null);
    void loadLinkedIds(point.id);
    // 只在切换目标需求点或重新打开时重置；point 对象因列表刷新换新不应清空选择
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, point?.id, loadLinkedIds]);

  const submit = async (ids: number[], _mode: 'all' | 'explicit', relinkCount: number) => {
    if (!point) return;
    const run = async () => {
      let result: LinkCasesResult;
      try {
        const { data } = await linkPointCases(point.id, ids, relinkCount > 0);
        result = data;
      } catch (error: any) {
        message.error(errorText(error, '关联用例失败'));
        throw error;
      }
      const detail = resultText(result);
      const changed = result.linked + result.relinked;
      if (changed > 0) {
        message.success(`已关联到「${point.title}」${detail ? `：${detail}` : ''}`);
        await loadLinkedIds(point.id);
        try {
          await onLinked();
        } catch {
          message.warning('关联已保存，但页面刷新失败，请手动刷新');
        }
      } else {
        message.info(`没有新增关联${detail ? `：${detail}` : ''}`);
      }
    };

    if (!relinkCount) {
      await run();
      return;
    }
    // 改挂会解除其他需求点的关联：必须让用户看到影响面后再执行
    await new Promise<void>((resolve, reject) => {
      modal.confirm({
        title: `确认改挂 ${relinkCount} 条用例？`,
        content: '这些用例已关联其他需求点，改挂后会解除原关联，原需求点的覆盖数会同步减少。',
        okText: '确认改挂',
        cancelText: '取消',
        okButtonProps: { danger: true },
        onOk: () => run().then(resolve).catch(reject),
        onCancel: () => reject(new Error('cancelled')),
      });
    });
  };

  return (
    <CaseLibraryPicker
      open={open}
      projectId={projectId}
      title={point ? `从用例库关联用例 · ${point.title}` : '从用例库关联用例'}
      targetIds={serverTargetIds ?? targetIds}
      targetTag="已关联本点"
      verb="关联"
      targetSummaryLabel="已关联需求点"
      showTargetLabel="显示已关联"
      emptyAddableText="没有可关联的新用例（可能都已关联到需求点）"
      allowRelink
      relink={relink}
      onRelinkChange={setRelink}
      submitLabel={(count, mode, relinkCount) => {
        const prefix = mode === 'all' ? '关联全部匹配的' : '关联选中的';
        return `${prefix} ${count} 条${relinkCount > 0 ? `（改挂 ${relinkCount}）` : ''}`;
      }}
      onSubmit={submit}
      onClose={onClose}
    />
  );
}
