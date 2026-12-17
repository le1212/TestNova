/** 发起用例评审：评审人加载、按角色快选与创建。 */
import { useState } from 'react';
import type { App } from 'antd';
import { createCaseReview, fetchCollaborationMembers } from '../api/caseLibrary';
import { errorText } from '../../../shared/lib/errorText';

type MessageApi = ReturnType<typeof App.useApp>['message'];

// 按角色快选（对标 Jira reviewer 的角色批量勾选）：内置常用角色 + 项目内实际出现的自定义角色
export const ROLE_QUICK_LABELS: Record<string, string> = {
  test_lead: '测试负责人', tester: '测试工程师', project_admin: '项目管理员',
  project_manager: '项目经理', developer: '开发人员', dev_lead: '开发负责人',
  project_guest: '访客',
};

interface ReviewOptions {
  projectId: number | undefined;
  selected: number[];
  setSelected: (ids: number[]) => void;
  message: MessageApi;
}

export function useCaseReview({ projectId, selected, setSelected, message }: ReviewOptions) {
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [reviewName, setReviewName] = useState('');
  const [reviewerOptions, setReviewerOptions] = useState<Array<{ value: number; label: string; role_codes?: string | null }>>([]);
  const [reviewerIds, setReviewerIds] = useState<number[]>([]);
  const [creatingReview, setCreatingReview] = useState(false);

  const reviewerQuickRoles = Array.from(new Set(
    reviewerOptions.flatMap((option) => (option.role_codes || '').split(',').filter(Boolean))
  )).filter((code) => ROLE_QUICK_LABELS[code]);

  const toggleReviewerRole = (roleCode: string) => {
    const members = reviewerOptions.filter((option) => (option.role_codes || '').split(',').includes(roleCode)).map((option) => option.value);
    const allSelected = members.every((id) => reviewerIds.includes(id));
    setReviewerIds(allSelected
      ? reviewerIds.filter((id) => !members.includes(id))
      : [...new Set([...reviewerIds, ...members])]);
  };

  const openReviewModal = async () => {
    if (!selected.length) return;
    setReviewName('');
    setReviewerIds([]);
    setReviewModalOpen(true);
    try {
      const data = await fetchCollaborationMembers(projectId as number);
      setReviewerOptions((data || []).map((member: any) => ({
        value: member.user_id ?? member.id,
        label: member.display_name || member.username || String(member.user_id ?? member.id),
        role_codes: member.role_codes ?? null,
      })));
    } catch {
      setReviewerOptions([]);
    }
  };

  const confirmCreateReview = async () => {
    if (!reviewName.trim()) {
      message.warning('请填写评审名称');
      return;
    }
    if (!reviewerIds.length) {
      message.warning('请至少选择一位评审人');
      return;
    }
    setCreatingReview(true);
    try {
      const data = await createCaseReview({
        project_id: projectId,
        name: reviewName.trim(),
        case_ids: selected,
        reviewer_ids: reviewerIds,
      });
      message.success('评审已发起，已通知评审人');
      setReviewModalOpen(false);
      setSelected([]);
      window.open(`/case-reviews/${data.review.id}`, '_blank');
    } catch (error: any) {
      message.error(errorText(error, '发起评审失败'));
    } finally {
      setCreatingReview(false);
    }
  };

  return {
    reviewModalOpen, setReviewModalOpen,
    reviewName, setReviewName,
    reviewerOptions, reviewerIds, setReviewerIds,
    creatingReview, reviewerQuickRoles, toggleReviewerRole,
    openReviewModal, confirmCreateReview,
  };
}

export type CaseReviewModel = ReturnType<typeof useCaseReview>;
