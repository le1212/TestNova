/** 变更回归：批次详情、仓库/连接/规则与同步设置。 */
import { Form, Input, Select } from 'antd';
import { createGitlabConnection, createGitlabRepo, createGitlabRule, deleteGitlabConnection, deleteGitlabRepo, deleteGitlabRule, getGitlabBatch, listGitlabWebhookSecrets, rotateGitlabWebhookSecret, saveGitlabProjectSettings, saveGitlabSettings, syncGitlab, syncGitlabRepo, testGitlabConnection, updateGitlabConnection, updateGitlabRepo, updateGitlabRule } from '../../../entities/gitlab';
import type { useRegressionData } from './useRegressionData';
import type { useRegressionReview } from './useRegressionReview';

export function useRegressionConfig(
  data: ReturnType<typeof useRegressionData>,
  review: ReturnType<typeof useRegressionReview>,
) {
  const {
    connections,
    setConnections,
    rules,
    versions,
    endpoints,
    setSyncSettings,
    setProjectSettings,
    detail,
    selectedCandidateIds,
    setBatchDetailOpen,
    setBatchDetail,
    setBatchDetailLoading,
    connectionModal,
    setConnectionModal,
    repoModal,
    setRepoModal,
    ruleModal,
    setRuleModal,
    connectionForm,
    repoForm,
    ruleForm,
    syncForm,
    projectForm,
    loadOverview,
    loadRepos,
    loadConnections,
    loadRules,
    loadBatchAutomation,
    startPolling,
    project,
    user,
    message,
    modal,
    isAdmin,
    canWrite,
  } = { ...data, ...review };
  const openBatchDetail = async (batchId: number) => {
    setBatchDetailOpen(true);
    setBatchDetailLoading(true);
    setBatchDetail(null);
    try {
      const { data } = await getGitlabBatch(batchId);
      setBatchDetail(data);
      void loadBatchAutomation(batchId);
    } catch {
      setBatchDetail(null);
    } finally {
      setBatchDetailLoading(false);
    }
  };

  const startSync = async (repoId?: number) => {
    if (!project) return;
    try {
      if (repoId) {
        await syncGitlabRepo(repoId);
      } else {
        await syncGitlab(project.id);
      }
      message.info('同步已启动，完成后会自动刷新');
      startPolling();
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const toggleRepo = async (repo: any, checked: boolean) => {
    try {
      await updateGitlabRepo(repo.id, { sync_enabled: checked });
      message.success(checked ? '已启用同步' : '已停用同步');
      void loadRepos();
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const openConnectionModal = (record?: any) => {
    connectionForm.resetFields();
    connectionForm.setFieldsValue(record ? { name: record.name, base_url: record.base_url, enabled: record.enabled, token: '' } : { enabled: true });
    setConnectionModal({ open: true, record });
  };

  const saveConnection = async () => {
    if (!isAdmin) return;
    let values: any;
    try {
      values = await connectionForm.validateFields();
    } catch {
      return;
    }
    try {
      if (connectionModal.record) {
        await updateGitlabConnection(connectionModal.record.id, values);
        message.success('连接已更新');
      } else {
        await createGitlabConnection(values);
        message.success('连接已创建');
      }
      setConnectionModal({ open: false });
      void loadConnections();
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const testConnection = async (record: any) => {
    try {
      const { data } = await testGitlabConnection(record.id);
      message.success(`连接正常：${data.user?.name || data.user?.username || 'Token 有效'}`);
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const loadWebhookSecrets = async () => {
    if (!isAdmin) return;
    try {
      const { data } = await listGitlabWebhookSecrets();
      const byConnection = new Map((data || []).map((row: any) => [Number(row.id), Boolean(row.secret_configured)]));
      setConnections((prev) => prev.map((row) => ({ ...row, secret_configured: byConnection.get(Number(row.id)) })));
    } catch {
      // 全局拦截器已提示
    }
  };

  const rotateWebhookSecret = async (record: any) => {
    try {
      const { data } = await rotateGitlabWebhookSecret(record.id);
      modal.info({
        title: 'Webhook 已生成，请立即复制',
        content: (
          <div>
            <p style={{ margin: '0 0 8px' }}>在 GitLab 项目「Settings → Webhooks」中配置：</p>
            <p style={{ margin: '0 0 4px' }}>URL：<code>{`${location.origin}/api/gitlab-webhook`}</code></p>
            <p style={{ margin: '0 0 4px' }}>Secret Token：<code style={{ userSelect: 'all' }}>{data.secret}</code></p>
            <p style={{ margin: '8px 0 0', color: '#b45309' }}>Secret 只显示这一次；触发事件勾选 Push events。</p>
          </div>
        ),
        width: 560,
      });
      void loadWebhookSecrets();
    } catch {
      // 全局拦截器已提示
    }
  };

  const removeConnection = async (record: any) => {
    try {
      await deleteGitlabConnection(record.id);
      message.success('连接已删除');
      void loadConnections();
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const openRepoModal = (record?: any) => {
    repoForm.resetFields();
    repoForm.setFieldsValue(record ? {
      connection_id: record.connection_id,
      project_path: record.path_with_namespace,
      name: record.name,
      branch_patterns: record.branch_patterns || [],
      sync_enabled: record.sync_enabled,
    } : {
      connection_id: connections[0]?.id,
      branch_patterns: [],
      sync_enabled: true,
    });
    setRepoModal({ open: true, record });
  };

  const saveRepo = async () => {
    if (!repoModal.record && !isAdmin) {
      message.warning('仓库接入仅系统管理员可操作');
      return;
    }
    let values: any;
    try {
      values = await repoForm.validateFields();
    } catch {
      return;
    }
    try {
      if (repoModal.record) {
        await updateGitlabRepo(repoModal.record.id, {
          name: values.name,
          branch_patterns: values.branch_patterns || [],
          sync_enabled: values.sync_enabled,
        });
        message.success('仓库已更新');
      } else {
        await createGitlabRepo({
          project_id: project?.id,
          connection_id: values.connection_id,
          project_path: values.project_path,
          name: values.name,
          branch_patterns: values.branch_patterns || [],
          sync_enabled: values.sync_enabled,
        });
        message.success('仓库已接入');
      }
      setRepoModal({ open: false });
      await Promise.all([loadRepos(), loadOverview()]);
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const removeRepo = async (record: any) => {
    try {
      await deleteGitlabRepo(record.id);
      message.success('仓库已删除');
      await Promise.all([loadRepos(), loadOverview(), loadRules()]);
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const openRuleModal = (record?: any) => {
    ruleForm.resetFields();
    ruleForm.setFieldsValue(record ? {
      rule_type: record.rule_type,
      repository_id: record.repository_id || undefined,
      pattern: record.pattern,
      module_id: record.module_id || undefined,
      include_subtree: record.include_subtree,
      priority: record.priority,
      enabled: record.enabled,
      note: record.note || '',
    } : {
      rule_type: 'path_glob',
      include_subtree: true,
      priority: 100,
      enabled: true,
    });
    setRuleModal({ open: true, record });
  };

  const saveRule = async () => {
    if (!canWrite) return;
    let values: any;
    try {
      values = await ruleForm.validateFields();
    } catch {
      return;
    }
    try {
      if (ruleModal.record) {
        await updateGitlabRule(ruleModal.record.id, values);
        message.success('规则已更新');
      } else {
        await createGitlabRule({ project_id: project?.id, ...values });
        message.success('规则已创建');
      }
      setRuleModal({ open: false });
      void loadRules();
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const removeRule = async (record: any) => {
    try {
      await deleteGitlabRule(record.id);
      message.success('规则已删除');
      void loadRules();
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const saveSyncSettings = async () => {
    if (!isAdmin) return;
    let values: any;
    try {
      values = await syncForm.validateFields();
    } catch {
      return;
    }
    try {
      const { data } = await saveGitlabSettings(values);
      setSyncSettings(data);
      message.success('同步设置已保存');
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const saveProjectSettings = async () => {
    if (!canWrite) return;
    let values: any;
    try {
      values = await projectForm.validateFields();
    } catch {
      return;
    }
    try {
      const { data } = await saveGitlabProjectSettings({ project_id: project?.id, ...values });
      setProjectSettings(data);
      message.success('核心回归设置已保存');
    } catch {
      // 全局请求拦截器已提示
    }
  };

  const acceptedCaseIds = (detail?.candidates || [])
    .filter((item: any) => selectedCandidateIds.includes(Number(item.id)) && item.status !== 'rejected')
    .map((item: any) => Number(item.case_id));

  /** 批次表单字段在「单推送生成」与「跨推送批量生成」两处复用，字段口径保持一致。 */
  const renderBatchFormFields = () => (
    <>
      <Form.Item name="version_id" label="归属版本" rules={[{ required: true, message: '请选择版本' }]}>
        <Select
          showSearch
          optionFilterProp="label"
          options={versions.map((version) => ({ value: version.id, label: `${version.name}${version.status === 'archived' ? '（已归档）' : ''}` }))}
        />
      </Form.Item>
      <Form.Item name="name" label="批次/轮次名称" rules={[{ required: true, message: '请填写名称' }]}>
        <Input maxLength={100} />
      </Form.Item>
      <Form.Item name="goal" label="回归目标">
        <Input.TextArea rows={2} maxLength={500} placeholder="例如：订单支付回调改造后的回归验证" />
      </Form.Item>
      <Form.Item name="scope_endpoints" label="适用端（留空 = 全部端）">
        <Select mode="multiple" allowClear options={endpoints.map((endpoint) => ({ value: endpoint.id, label: endpoint.name }))} placeholder="默认全部端" />
      </Form.Item>
    </>
  );

  /** 行内展开：首次展开时懒加载该推送的提交与文件（复用详情接口），已加载的用缓存不再请求。 */

  return {
    openBatchDetail, startSync, toggleRepo, openConnectionModal, saveConnection, testConnection, loadWebhookSecrets, rotateWebhookSecret, removeConnection, openRepoModal, saveRepo, removeRepo, openRuleModal, saveRule, removeRule, saveSyncSettings, saveProjectSettings, acceptedCaseIds, renderBatchFormFields,
  };
}
