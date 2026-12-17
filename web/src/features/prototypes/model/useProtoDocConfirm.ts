/** 原型需求草稿：确认落库与任务消费。 */
import { confirmDraftRequirement } from '../../../entities/prototype';
import { consumeExtractionTask } from '../../../entities/requirement';
import { describeRequestError } from '../lib/protoDocDraftHelpers';
import type { ConfirmResult, ConflictView, PrototypeRef, SectionAction } from './protoDocTypes';
import type { useProtoDocFlow } from './useProtoDocFlow';
import type { useProtoDocPlan } from './useProtoDocPlan';

export function useProtoDocConfirm(flow: ReturnType<typeof useProtoDocFlow>, plan: ReturnType<typeof useProtoDocPlan>, env: {
  projectId: number;
  onClose: () => void;
  onCreated?: (_id: number, _name: string, _appended: boolean) => void;
  message: any;
}) {
  const { projectId, onClose, onCreated, message } = env;
  const {
    draft, decisions, prototypeGuard, planReady, planError, mode, targetId, docName,
    generatePoints, sourceBoardIds, draftTaskIdRef, setConfirming, setServerConflicts, setPrototypeGuard,
  } = flow;
  const { refreshPlan } = plan;
  const consumeDraftTask = () => {
    const id = draftTaskIdRef.current;
    if (!id) return;
    draftTaskIdRef.current = null;
    consumeExtractionTask(id).catch(() => {});
  };

  const confirmPersist = async () => {
    if (!draft) return;
    const writableSections = draft.sections.filter((section) => (decisions[section.uid]?.action || 'skip') !== 'skip');
    // 无写入：不是「落库失败」，而是这份草稿已经不需要变更；标记消费并收尾，避免下次打开反复提示
    if (!writableSections.length) {
      consumeDraftTask();
      message.info('没有需要写入的变更，草稿已标记完成');
      onClose();
      return;
    }
    if (prototypeGuard.conflict === 'mixed_draft') {
      message.error('本次草稿混入了多个原型的画板，请按原型拆分后分别生成', 6);
      return;
    }
    if (prototypeGuard.conflict === 'target_mismatch') {
      message.error('目标文档与本次草稿不是同一个原型，请改为新建文档或切换到匹配的文档', 6);
      return;
    }
    const invalidIndex = draft.sections.findIndex((section) => (decisions[section.uid]?.action || 'skip') !== 'skip' && (!section.title.trim() || !section.content.trim()));
    if (invalidIndex >= 0) {
      message.warning(`第 ${invalidIndex + 1} 章缺少标题或正文，请补全或设为跳过`);
      return;
    }
    if (!planReady) {
      message.warning(planError ? '章节去重校验失败，请先重试校验' : '正在校验章节匹配，请稍候');
      return;
    }
    if (mode === 'append' && !targetId) {
      message.warning('请选择要追加的需求文档');
      return;
    }
    setConfirming(true);
    setServerConflicts([]);
    try {
      const { data } = await confirmDraftRequirement<ConfirmResult>(
        {
          project_id: projectId,
          name: docName.trim() || draft.title || '原型需求文档',
          target_requirement_id: mode === 'append' ? targetId : null,
          task_id: draftTaskIdRef.current,
          source_board_ids: sourceBoardIds,
          sections: draft.sections.map((section) => {
            const decision = decisions[section.uid] || {
              action: 'skip' as SectionAction,
              targetSectionId: null,
              targetSectionTitle: null,
              manual: false,
            };
            return {
              title: section.title,
              content: section.content,
              category: section.category || '',
              priority: section.priority || 'P2',
              board_ids: section.board_ids,
              action: decision.action,
              target_section_id: decision.targetSectionId,
              target_section_title: decision.targetSectionTitle,
            };
          }),
          generate_points: generatePoints,
        });
      if (data.noop) {
        consumeDraftTask();
        message.info('本次生成内容与已有章节一致，没有需要写入的变更');
        refreshPlan();
        return;
      }
      consumeDraftTask();
      const extra = [
        data.point_count ? `${data.point_count} 个新需求点` : '',
        data.points_updated ? `同步 ${data.points_updated} 个需求点` : '',
        data.linked ? `${data.linked} 条画板绑定` : '',
      ].filter(Boolean).join('、');
      const changedParts = [
        data.updated ? `更新 ${data.updated} 个章节` : '',
        data.added ? `新增 ${data.added} 个章节` : '',
      ].filter(Boolean).join('、');
      const summary = data.appended
        ? `已向「${data.name}」${changedParts}`
        : `需求文档「${data.name}」已创建：${data.added} 个章节`;
      message.success(`${summary}${extra ? `，${extra}` : ''}`, 5);
      if (data.annotations_affected > 0) {
        message.warning(`本次更新涉及 ${data.annotations_affected} 条原文批注，请到阅读器复核位置`, 8);
      }
      if (data.unlocated?.length) {
        message.warning(`有 ${data.unlocated.length} 个章节未能定位，画板绑定已跳过，可在原型查看器中手动补绑`, 8);
      }
      onCreated?.(data.id as number, data.name, data.appended);
      onClose();
    } catch (caughtError: unknown) {
      const status = (caughtError as { response?: { status?: number } })?.response?.status;
      const responseData = (caughtError as {
        response?: { data?: {
          error?: string;
          code?: string;
          conflict_sections?: Array<{ index: number; title: string; existing_section_id?: string; existing_title?: string }>;
          draft_prototypes?: PrototypeRef[];
          target_prototypes?: PrototypeRef[];
          suggested_requirement_id?: number | null;
        } };
      })?.response?.data;
      if (status === 409 && responseData?.code === 'target_prototype_mismatch') {
        setPrototypeGuard({
          draft: responseData.draft_prototypes || [],
          target: responseData.target_prototypes || [],
          conflict: 'target_mismatch',
          suggestedId: responseData.suggested_requirement_id ?? null,
        });
        message.warning(responseData.error || '目标文档与本次草稿不是同一个原型，请改为新建文档', 8);
        refreshPlan();
      } else if (status === 409 && Array.isArray(responseData?.conflict_sections) && responseData!.conflict_sections!.length) {
        const byIndex = new Map(draft.sections.map((section, index) => [index, section.uid]));
        const nextConflicts: ConflictView[] = [];
        for (const conflict of responseData!.conflict_sections!) {
          const uid = byIndex.get(conflict.index);
          if (uid === undefined) continue;
          nextConflicts.push({
            uid,
            index: conflict.index,
            title: conflict.title,
            existingSectionId: conflict.existing_section_id || null,
            existingTitle: conflict.existing_title || null,
          });
        }
        setServerConflicts(nextConflicts);
        message.warning('有章节标题与已有章节重名，请按提示改为更新、改名或跳过后重试', 6);
        // 目标文档可能刚被他人更新：按最新原文刷新匹配建议，但保留用户已手动选择的动作
        refreshPlan();
      } else if (status === 409) {
        // target_section_changed：目标章节结构已变化，按最新原文重新校验后再落库
        message.warning(responseData?.error || '目标文档已变化，正在重新校验', 6);
        refreshPlan();
      } else {
        message.error(describeRequestError(caughtError, '落库失败，请重试'), 6);
      }
    } finally {
      setConfirming(false);
    }
  };


  return { confirmPersist, consumeDraftTask };
}
