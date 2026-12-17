/** 变更回归：筛选、推送评审与批量生成。 */
import dayjs from 'dayjs';
import { analyzeGitlabPush, bulkAnalyzeGitlabPushes, bulkPatchGitlabCandidates, createCoreGitlabBatch, createGitlabBatch, getGitlabPush, listCandidatesByPushes, patchGitlabCandidate } from '../../../entities/gitlab';
import { errorText } from '../../../shared/lib/errorText';
import { EMPTY_FILTERS } from './regressionShared';
import type { useRegressionData } from './useRegressionData';

export function useRegressionReview(data: ReturnType<typeof useRegressionData>) {
  const {
    setTab,
    setRefreshTick,
    versions,
    setPushPage,
    draftFilters,
    setDraftFilters,
    setQueryFilters,
    selectedPushIds,
    setSelectedPushIds,
    setBulkAnalyzing,
    reanalyzing,
    setReanalyzing,
    setDetailOpen,
    setDetailPushId,
    setDetailLoading,
    setDetailError,
    detail,
    setDetail,
    setDetailTab,
    selectedCandidateIds,
    setSelectedCandidateIds,
    setBatchOpen,
    setBatchSubmitting,
    batchPushIds,
    setBatchPushIds,
    batchCaseIds,
    setBatchCaseIds,
    setCrossOpen,
    setCrossLoading,
    setCrossSubmitting,
    setCrossCandidates,
    crossSelectedIds,
    setCrossSelectedIds,
    setCoreOpen,
    setCoreSubmitting,
    setCoreCount,
    batchForm,
    crossForm,
    coreForm,
    loadOverview,
    loadBatches,
    project,
    message,
  } = data;
  const applyFilters = () => {
    setQueryFilters({ ...draftFilters });
    setPushPage(1);
    setSelectedPushIds([]);
  };

  const resetFilters = () => {
    setDraftFilters(EMPTY_FILTERS);
    setQueryFilters(EMPTY_FILTERS);
    setPushPage(1);
    setSelectedPushIds([]);
  };

  const openDetail = async (pushId: number) => {
    setDetailOpen(true);
    setDetailPushId(pushId);
    setDetailLoading(true);
    setDetailError('');
    setDetail(null);
    setDetailTab('candidates');
    try {
      const { data } = await getGitlabPush(pushId);
      setDetail(data);
      setSelectedCandidateIds((data.candidates || []).filter((item: any) => item.status === 'accepted' || (item.status !== 'rejected' && item.tier === 'must')).map((item: any) => Number(item.id)));
    } catch (error: any) {
      setDetailError(errorText(error, '推送详情加载失败'));
    } finally {
      setDetailLoading(false);
    }
  };

  const reloadDetail = async () => {
    if (!detail?.push?.id) return;
    const { data } = await getGitlabPush(detail.push.id);
    setDetail(data);
    setSelectedCandidateIds((data.candidates || []).filter((item: any) => item.status === 'accepted' || (item.status !== 'rejected' && item.tier === 'must')).map((item: any) => Number(item.id)));
  };

  const updateCandidate = async (candidateId: number, status: 'accepted' | 'rejected' | 'pending') => {
    try {
      await patchGitlabCandidate(candidateId, status);
      setDetail((prev: any) => prev ? { ...prev, candidates: prev.candidates.map((item: any) => item.id === candidateId ? { ...item, status } : item) } : prev);
      void loadOverview();
      setRefreshTick((value) => value + 1);
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const bulkUpdateCandidates = async (status: 'accepted' | 'rejected') => {
    if (!selectedCandidateIds.length) {
      message.warning('请先选择候选');
      return;
    }
    try {
      await bulkPatchGitlabCandidates(selectedCandidateIds, status);
      message.success(status === 'accepted' ? '已接受选中候选' : '已拒绝选中候选');
      await reloadDetail();
      void loadOverview();
      setRefreshTick((value) => value + 1);
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const reanalyzePush = async () => {
    if (!detail?.push?.id || reanalyzing) return;
    setReanalyzing(true);
    try {
      const { data } = await analyzeGitlabPush(detail.push.id);
      const candidates = Number(data?.candidates ?? 0);
      if (candidates > 0) {
        message.success(`AI 影响分析完成，产生 ${candidates} 条候选`);
      } else if (data?.change_intent) {
        message.info('AI 影响分析完成：本次变更为全新功能或未匹配到相关用例，暂无既有用例需要回归。建议为本功能补充用例后重新分析。');
      } else {
        message.warning('AI 影响分析完成，但未召回任何用例候选。可检查知识库是否已收录相关用例，或在「仓库与规则」中配置常驻标签规则。');
      }
      await reloadDetail();
      void loadOverview();
      setRefreshTick((value) => value + 1);
    } catch {
      // 全局请求拦截器已提示
    } finally {
      setReanalyzing(false);
    }
  };

  const bulkAnalyze = async () => {
    if (!selectedPushIds.length) {
      message.warning('请先选择推送');
      return;
    }
    setBulkAnalyzing(true);
    try {
      const { data } = await bulkAnalyzeGitlabPushes(selectedPushIds);
      message.success(`已分析 ${data.analyzed} 条推送，产生 ${data.candidates} 条候选`);
      setSelectedPushIds([]);
      setRefreshTick((value) => value + 1);
      void loadOverview();
    } catch {
      // 全局请求拦截器已提示
    } finally {
      setBulkAnalyzing(false);
    }
  };

  const openBatchModal = (pushIds: number[], caseIds: number[]) => {
    if (!caseIds.length) {
      message.warning('请先选择要纳入回归的用例');
      return;
    }
    if (!versions.length) {
      message.warning('当前项目还没有版本，请先在「版本测试」创建版本');
      return;
    }
    const activeVersion = versions.find((version) => version.status !== 'archived') || versions[0];
    setBatchPushIds(pushIds);
    setBatchCaseIds(caseIds);
    batchForm.resetFields();
    batchForm.setFieldsValue({
      version_id: activeVersion?.id,
      name: `回归 ${dayjs().format('YYYY-MM-DD')}${pushIds.length ? ` · ${pushIds.length} 条推送` : ''}`,
      goal: '',
      scope_endpoints: [],
    });
    setBatchOpen(true);
  };

  const openCrossBatch = async () => {
    if (!selectedPushIds.length) {
      message.warning('请先选择推送');
      return;
    }
    if (!versions.length) {
      message.warning('当前项目还没有版本，请先在「版本测试」创建版本');
      return;
    }
    setCrossOpen(true);
    setCrossLoading(true);
    setCrossCandidates([]);
    setCrossSelectedIds([]);
    crossForm.resetFields();
    crossForm.setFieldsValue({
      version_id: (versions.find((version) => version.status !== 'archived') || versions[0])?.id,
      name: `回归 ${dayjs().format('YYYY-MM-DD')} · ${selectedPushIds.length} 条推送`,
      goal: '',
      scope_endpoints: [],
    });
    try {
      const { data } = await listCandidatesByPushes(project?.id, selectedPushIds);
      setCrossCandidates(data.candidates || []);
      setCrossSelectedIds((data.candidates || []).filter((item: any) => item.status === 'accepted' || item.tier === 'must').map((item: any) => Number(item.case_id)));
    } catch {
      // 全局请求拦截器已提示
    } finally {
      setCrossLoading(false);
    }
  };

  const submitCrossBatch = async () => {
    if (!crossSelectedIds.length) {
      message.warning('请至少选择一条用例');
      return;
    }
    let values: any;
    try {
      values = await crossForm.validateFields();
    } catch {
      return;
    }
    setCrossSubmitting(true);
    try {
      const { data } = await createGitlabBatch({
        project_id: project?.id,
        version_id: values.version_id,
        name: values.name,
        goal: values.goal,
        case_ids: crossSelectedIds,
        push_ids: selectedPushIds,
        scope_endpoints: values.scope_endpoints || [],
      });
      message.success(`回归批次已创建，执行轮次 #${data.round_id}`);
      setCrossOpen(false);
      setSelectedPushIds([]);
      setTab('batches');
      await Promise.all([loadBatches(), loadOverview()]);
    } catch {
      // 全局请求拦截器已提示
    } finally {
      setCrossSubmitting(false);
    }
  };

  const openCoreBatch = () => {
    if (!versions.length) {
      message.warning('当前项目还没有版本，请先在「版本测试」创建版本');
      return;
    }
    const activeVersion = versions.find((version) => version.status !== 'archived') || versions[0];
    coreForm.resetFields();
    coreForm.setFieldsValue({
      version_id: activeVersion?.id,
      name: `核心回归 ${dayjs().format('YYYY-MM-DD')}`,
      limit: 100,
      scope_endpoints: [],
    });
    setCoreCount(null);
    setCoreOpen(true);
  };

  const submitCoreBatch = async () => {
    let values: any;
    try {
      values = await coreForm.validateFields();
    } catch {
      return;
    }
    setCoreSubmitting(true);
    try {
      const { data } = await createCoreGitlabBatch({
        project_id: project?.id,
        version_id: values.version_id,
        name: values.name,
        limit: values.limit,
        scope_endpoints: values.scope_endpoints || [],
      });
      message.success(`核心回归批次已创建，执行轮次 #${data.round_id}（${data.case_count} 条用例）`);
      setCoreOpen(false);
      setTab('batches');
      await Promise.all([loadBatches(), loadOverview()]);
    } catch {
      // 全局请求拦截器已提示
    } finally {
      setCoreSubmitting(false);
    }
  };

  const submitBatch = async () => {    let values: any;
    try {
      values = await batchForm.validateFields();
    } catch {
      return;
    }
    setBatchSubmitting(true);
    try {
      const { data } = await createGitlabBatch({
        project_id: project?.id,
        version_id: values.version_id,
        name: values.name,
        goal: values.goal,
        case_ids: batchCaseIds,
        push_ids: batchPushIds,
        scope_endpoints: values.scope_endpoints || [],
      });
      message.success(`回归批次已创建，执行轮次 #${data.round_id}`);
      setBatchOpen(false);
      setDetailOpen(false);
      setTab('batches');
      await Promise.all([loadBatches(), loadOverview()]);
    } catch {
      // 全局请求拦截器已提示
    } finally {
      setBatchSubmitting(false);
    }
  };


  return {
    applyFilters, resetFilters, openDetail, reloadDetail, updateCandidate, bulkUpdateCandidates, reanalyzePush, bulkAnalyze, openBatchModal, openCrossBatch, submitCrossBatch, openCoreBatch, submitCoreBatch, submitBatch,
  };
}
