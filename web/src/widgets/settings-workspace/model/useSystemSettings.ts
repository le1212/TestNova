/** 系统设置：状态、数据加载与所有操作（按标签页聚合，供 SettingsTabs 消费）。 */
/** 系统设置、AI 服务配置、MCP 服务和 Skill 管理。 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Form, App as AntApp } from 'antd';
import dayjs from 'dayjs';
import { triggerDownload } from '../../../shared/api/client';
import { createBackupNow, deleteBackupFile, downloadBackupFile, exportJsonBackup, getAiSettings, getAiUsage, getDigestSettings, getFigmaSettings, getNotificationSettings, listAssignableUsers, listAuditLogs, listBackupFiles, listProjectMembers, listProjectRoles, listRoles, listUsers, removeProjectMember as requestRemoveProjectMember, resetUserPassword as requestResetUserPassword, restoreJsonBackup, sendDigestNow as requestSendDigestNow, testFigmaConnection, toggleUserStatus as requestToggleUserStatus, updateAiSettings, updateDigestSettings, updateFigmaSettings, updateNotificationSettings, updateProjectMemberRoles } from '../../../entities/settings';
import { listProjectRows } from '../../../entities/session';
import { readAiStatus, readAttachmentStats, readRagStatus, reindexRag } from '../api/settingsWorkspace';
import { deleteAutomationSession, listAutomationSessions, readAutomationProjectSettings, saveAutomationProjectSettings } from '../../../entities/automation';
import { isSystemAdmin } from '../../../shared/lib/permissions';
import { useStore } from '../../../entities/session';


export const AUDIT_ACTION_LABEL: Record<string, string> = {
  login: '登录系统', logout: '退出系统', create: '新建', update: '修改', delete: '删除',
  restore: '恢复数据', import: '导入数据', export: '导出数据', backup: '创建备份',
  backup_delete: '删除备份', settings_update: '修改系统设置', password_change: '修改密码',
  profile_updated: '修改个人信息', password_reset: '重置密码',
  user_created: '新增用户', user_deleted: '删除用户',
  role_created: '创建角色', role_updated: '更新角色',
  member_removed: '移除项目成员', member_role_changed: '调整项目成员角色',
  decision_defect_quality_check: '缺陷质量评审',
  decision_case_executability_check: '用例可执行性评审',
  decision_requirement_point_quality_check: '需求点可测性评审',
  decision_failure_triage: '执行失败分流',
  regression_core_batch_create: '创建核心回归批次',
};
export const JOB_STATUS_LABEL: Record<string, string> = { queued: '排队中', running: '处理中', completed: '已完成', failed: '失败' };
/** 大数字千分位：token 量级动辄六位数，原样展示难读。 */
export const formatTokens = (value?: number) => Number(value || 0).toLocaleString('en-US');


export function useSystemSettings() {
  const { message } = AntApp.useApp();
  const user = useStore((s) => s.user);
  const project = useStore((s) => s.project);
  const isAdmin = isSystemAdmin(user);
  const [aiForm] = Form.useForm();
  const [aiStatus, setAiStatus] = useState<{ configured: boolean; model: string; base_url: string } | null>(null);
  const [ragStatus, setRagStatus] = useState<any>(null);
  const embeddingBaseUrl = Form.useWatch('embedding_base_url', aiForm) as string | undefined;
  // 服务状态仪表：对话卡看连接配置，向量卡看知识库实际健康度（模型/失败分块），而不是只看「填没填」
  const chatService = {
    ok: Boolean(aiStatus?.configured),
    name: aiStatus?.model || '未配置模型',
    host: aiStatus?.configured ? aiStatus.base_url : '尚未配置服务地址与密钥，AI 功能不可用',
  };
  const vectorService = (() => {
    if (!ragStatus) return { cls: 'is-off', state: '检测中', name: '—', host: '' };
    const model = ragStatus.model || '';
    if (!model) return { cls: 'is-off', state: '关键词模式', name: '未启用向量', host: '向量模型为空，仅使用关键词检索' };
    const failed = ragStatus.chunks?.failed || 0;
    return {
      cls: failed > 0 ? 'is-warn' : 'is-ok',
      state: failed > 0 ? `${failed} 块失败` : '检索就绪',
      name: model,
      host: embeddingBaseUrl || aiStatus?.base_url || '',
    };
  })();
  const [ragLoading, setRagLoading] = useState(false);
  /** AI 用量（近 7 天）：每次模型调用记账的汇总，供应商未回 usage 的按估算单列。 */
  const [aiUsage, setAiUsage] = useState<any>(null);
  const [digestForm] = Form.useForm();
  const [digestProjects, setDigestProjects] = useState<Array<{ value: number; label: string }>>([]);
  const [digestSaving, setDigestSaving] = useState(false);
  const [digestSending, setDigestSending] = useState(false);
  const [notificationRetention, setNotificationRetention] = useState(90);
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationSettingsReady, setNotificationSettingsReady] = useState(false);
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [permissions, setPermissions] = useState<any[]>([]);
  const [projectMembers, setProjectMembers] = useState<any[]>([]);
  const [memberRoles, setMemberRoles] = useState<any[]>([]);
  const [assignableUsers, setAssignableUsers] = useState<any[]>([]);
  const [membersManageable, setMembersManageable] = useState(false);
  const [roleOpen, setRoleOpen] = useState(false);
  const [roleForm] = Form.useForm();
  const [memberOpen, setMemberOpen] = useState(false);
  const [memberForm] = Form.useForm();
  const [userOpen, setUserOpen] = useState(false);
  const [userForm] = Form.useForm();
  const [resetTarget, setResetTarget] = useState<any>(null);
  const [resetForm] = Form.useForm();
  const [attachStats, setAttachStats] = useState<{ count: number; size: number } | null>(null);
  const [backups, setBackups] = useState<any[]>([]);
  const [backupLoading, setBackupLoading] = useState(false);
  const [jsonBackupLoading, setJsonBackupLoading] = useState(false);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditFilter, setAuditFilter] = useState<string>('');
  const [automationSettings, setAutomationSettings] = useState<{ retry_count: number; parallel_workers?: number; session_name?: string | null }>({ retry_count: 1 });
  const [sessions, setSessions] = useState<Array<{ name: string; origins_count: number; updated_at: string }>>([]);
  const restoreInput = useRef<HTMLInputElement>(null);
  const [auditPanel, setAuditPanel] = useState<HTMLDivElement | null>(null);
  const [auditScrollY, setAuditScrollY] = useState(360);

  // 审计表体高度跟随面板（标签页懒挂载后才能拿到节点）；包裹盒按内容收缩，分页仍贴面板底
  useLayoutEffect(() => {
    if (!auditPanel) return;
    const update = () => {
      const body = auditPanel.querySelector<HTMLElement>('.ant-table-body');
      if (!body) return;
      const pagination = auditPanel.querySelector<HTMLElement>('.ant-table-pagination');
      // 24=面板底部内边距 14=分页上边距 1=包裹盒下边框
      const reserve = 24 + (pagination?.getBoundingClientRect().height ?? 35) + 14 + 1;
      const bodyTop = body.getBoundingClientRect().top - auditPanel.getBoundingClientRect().top;
      const next = Math.max(200, Math.floor(auditPanel.clientHeight - bodyTop - reserve));
      setAuditScrollY((current) => (current === next ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(auditPanel);
    return () => observer.disconnect();
  }, [auditPanel]);

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  };

  useEffect(() => {
    if (!isAdmin) return;
    getAiSettings().then(({ data }) => {
      const { api_key: _api_key, api_key_configured, api_key_hint: _api_key_hint, ...safeConfig } = data;
      aiForm.setFieldsValue(safeConfig);
      if (api_key_configured) aiForm.setFieldValue('api_key', undefined);
    });
    if (isAdmin) loadFigmaInfo().catch(() => {});
    readAiStatus().then(({ data }) => setAiStatus(data)).catch(() => {});
    readAttachmentStats().then(({ data }) => setAttachStats(data)).catch(() => {});
    getAiUsage(7).then(({ data }) => setAiUsage(data)).catch(() => {});
    loadDigestSettings().catch(() => {});
    void loadNotificationSettings();
    loadBackups();
  }, [isAdmin]);

  const loadNotificationSettings = async () => {
    try {
      const { data } = await getNotificationSettings();
      setNotificationRetention(Number(data.retention_days ?? 90));
      setNotificationSettingsReady(true);
    } catch {
      // 旧服务端没有该接口时先不展示页签，重启后自动出现
      setNotificationSettingsReady(false);
    }
  };

  const saveNotificationSettings = async () => {
    setNotificationSaving(true);
    try {
      await updateNotificationSettings({ retention_days: notificationRetention });
      message.success('通知留存设置已保存');
    } finally {
      setNotificationSaving(false);
    }
  };

  const loadDigestSettings = async () => {
    const [{ data: digest }, { data: projects }] = await Promise.all([
      getDigestSettings(),
      listProjectRows(),
    ]);
    digestForm.setFieldsValue({
      enabled: digest.enabled,
      time: dayjs(digest.time || '09:00', 'HH:mm'),
      project_ids: digest.project_ids || [],
    });
    setDigestProjects((Array.isArray(projects) ? projects : []).map((item: any) => ({ value: item.id, label: item.name })));
  };

  const saveDigest = async () => {
    const values = await digestForm.validateFields();
    setDigestSaving(true);
    try {
      await updateDigestSettings({
        enabled: values.enabled,
        time: values.time ? values.time.format('HH:mm') : '09:00',
        project_ids: values.project_ids || [],
      });
      message.success('质量摘要设置已保存');
    } finally {
      setDigestSaving(false);
    }
  };

  const sendDigestNow = async () => {
    setDigestSending(true);
    try {
      const { data } = await requestSendDigestNow();
      message.success(`已推送：${data.projects} 个项目 / ${data.recipients} 条通知`);
    } finally {
      setDigestSending(false);
    }
  };

  const loadRagStatus = async () => {
    if (!project?.id) {
      setRagStatus(null);
      return;
    }
    const { data } = await readRagStatus(project.id);
    setRagStatus(data);
  };

  useEffect(() => {
    loadRagStatus().catch(() => {});
  }, [project?.id]);

  const loadBackups = async () => {
    const { data } = await listBackupFiles();
    setBackups(data.backups);
  };

  const onBackupNow = async () => {
    setBackupLoading(true);
    try {
      // 全量备份包含 682MB 量级库的快照与 checkpoint，远超默认 30s，单独放宽
      const { data } = await createBackupNow();
      setBackups(data.backups);
      message.success('备份完成');
    } finally {
      setBackupLoading(false);
    }
  };

  const onDownloadBackup = async (name: string) => {
    const res = await downloadBackupFile(name);
    triggerDownload(res.data as any, `${name}.tar`);
  };

  const onDeleteBackup = async (name: string) => {
    const { data } = await deleteBackupFile(name);
    setBackups(data.backups);
    message.success('备份已删除');
  };

  const loadAuditLogs = async (page = auditPage, action = auditFilter) => {
    const params: any = { page, page_size: 50 };
    if (action) params.action = action;
    const { data } = await listAuditLogs(params);
    setAuditLogs(data.rows);
    setAuditTotal(data.total);
  };

  useEffect(() => {
    if (isAdmin) { loadUsers(); loadRoles(); }
  }, [isAdmin]);

  const loadUsers = async () => {
    const { data } = await listUsers();
    setUsers(data);
  };

  const loadRoles = async () => {
    const { data } = await listRoles();
    setRoles(data.roles || []);
    setPermissions(data.permissions || []);
  };

  const createRole = async (values: any) => {
    await createRole(values);
    message.success('角色已创建');
    setRoleOpen(false);
    roleForm.resetFields();
    await loadRoles();
  };

  const toggleUserStatus = async (row: any) => {
    await requestToggleUserStatus(row.id, row.status === 'disabled' ? 'active' : 'disabled');
    message.success(row.status === 'disabled' ? '账户已启用' : '账户已禁用');
    await loadUsers();
  };

  const deleteUser = async (row: any) => {
    await deleteUser(row.id);
    message.success(`已删除用户「${row.display_name || row.username}」`);
    await loadUsers();
  };

  const loadProjectMembers = async () => {
    if (!project?.id) { setProjectMembers([]); setMembersManageable(false); return; }
    try {
      // 角色/可指派用户走项目级端点，项目经理（非管理员）同样可用；403 表示无成员管理权
      const [members, roles, assignables] = await Promise.all([
        listProjectMembers(project.id),
        listProjectRoles(project.id),
        listAssignableUsers(project.id),
      ]);
      setProjectMembers(members.data);
      setMemberRoles(roles.data);
      setAssignableUsers(assignables.data);
      setMembersManageable(true);
    } catch {
      setProjectMembers([]);
      setMembersManageable(false);
    }
  };

  const saveProjectMember = async (values: any) => {
    if (!project?.id) return;
    await updateProjectMemberRoles(project.id, values.user_id, values.roles);
    message.success('项目成员角色已保存');
    setMemberOpen(false);
    memberForm.resetFields();
    await loadProjectMembers();
  };

  const removeProjectMember = async (userId: number) => {
    if (!project?.id) return;
    await requestRemoveProjectMember(project.id, userId);
    message.success('已移除项目成员');
    await loadProjectMembers();
  };

  useEffect(() => {
    if (project?.id) loadProjectMembers().catch(() => {});
  }, [isAdmin, project?.id]);

  const loadAutomationSettings = async () => {
    if (!project?.id) return;
    const [{ data: settings }, { data: sessionRows }] = await Promise.all([
      readAutomationProjectSettings(project.id),
      listAutomationSessions(project.id),
    ]);
    setAutomationSettings(settings || { retry_count: 1 });
    setSessions(sessionRows || []);
  };

  const saveAutomationSettings = async (patch: { retry_count?: number; parallel_workers?: number; session_name?: string | null }) => {
    if (!project?.id) return;
    const { data } = await saveAutomationProjectSettings(project.id, {
      retry_count: patch.retry_count ?? automationSettings.retry_count,
      parallel_workers: patch.parallel_workers ?? automationSettings.parallel_workers ?? 1,
      session_name: patch.session_name !== undefined ? patch.session_name : automationSettings.session_name || '',
    });
    setAutomationSettings(data);
    message.success('自动化设置已保存');
  };

  const deleteSession = async (name: string) => {
    if (!project?.id) return;
    await deleteAutomationSession(name, project.id);
    message.success(`登录态「${name}」已删除`);
    await loadAutomationSettings();
  };

  const [aiSaving, setAiSaving] = useState(false);
  const saveAi = async (values: any) => {
    setAiSaving(true);
    try {
      await updateAiSettings(values);
      message.success('AI 配置已保存');
      readAiStatus().then(({ data }) => setAiStatus(data));
    } finally {
      setAiSaving(false);
    }
  };

  /* ---------- Figma 集成：PAT 管理 + 连通性测试 ---------- */
  const [figmaInfo, setFigmaInfo] = useState<{ pat_configured: boolean; pat_hint: string } | null>(null);
  const [figmaPat, setFigmaPat] = useState('');
  const [figmaSaving, setFigmaSaving] = useState(false);
  const [figmaTesting, setFigmaTesting] = useState(false);
  const [figmaTestResult, setFigmaTestResult] = useState<{ ok: boolean; handle?: string; email?: string; error?: string } | null>(null);

  const loadFigmaInfo = async () => {
    const { data } = await getFigmaSettings();
    setFigmaInfo(data);
  };

  const saveFigma = async () => {
    setFigmaSaving(true);
    try {
      const { data } = await updateFigmaSettings({ pat: figmaPat.trim() });
      setFigmaInfo(data);
      setFigmaPat('');
      setFigmaTestResult(null);
      message.success(data.pat_configured ? 'Figma 令牌已保存' : 'Figma 令牌已清除');
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setFigmaSaving(false);
    }
  };

  const testFigma = async () => {
    setFigmaTesting(true);
    try {
      const { data } = await testFigmaConnection();
      setFigmaTestResult(data);
    } catch {
      setFigmaTestResult({ ok: false, error: '连通测试请求失败' });
    } finally {
      setFigmaTesting(false);
    }
  };

  const rebuildRag = async (force = false) => {
    if (!project?.id) {
      message.info('请先选择项目');
      return;
    }
    setRagLoading(true);
    try {
      const { data } = await reindexRag(project.id, force);
      setRagStatus(data.status);
      message.success(data.jobId ? '知识库索引任务已启动' : '知识库已是最新状态');
    } finally {
      setRagLoading(false);
    }
  };

  const createUser = async (values: any) => {
    await createUser(values);
    message.success('用户已创建');
    setUserOpen(false);
    userForm.resetFields();
    loadUsers();
  };

  const resetUserPassword = async (values: { new_password: string }) => {
    if (!resetTarget) return;
    await requestResetUserPassword(resetTarget.id, values);
    message.success(`已重置 ${resetTarget.display_name || resetTarget.username} 的密码，其登录会话已全部失效`);
    setResetTarget(null);
    resetForm.resetFields();
  };

  const onBackup = async () => {
    setJsonBackupLoading(true);
    try {
      const res = await exportJsonBackup();
      triggerDownload(res.data as any, `tcm_backup_${new Date().toISOString().slice(0, 10)}.json`);
      message.success('备份已导出');
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setJsonBackupLoading(false);
    }
  };

  const onRestore = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setRestoreLoading(true);
    try {
      // 以文件上传而非 JSON body：大备份会超出请求体上限
      const form = new FormData();
      form.append('file', file);
      const { data } = await restoreJsonBackup(form);
      const requeued = Number(data?.requeued_projects || 0);
      message.success(requeued ? `数据恢复完成，已排队重建 ${requeued} 个项目的向量索引，请刷新页面` : '数据恢复完成，请刷新页面');
      await loadBackups();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setRestoreLoading(false);
    }
  };


  return {
    aiForm, digestForm, roleForm, memberForm, userForm, resetForm, aiStatus, setAiStatus, ragStatus, setRagStatus, ragLoading, setRagLoading, aiUsage, setAiUsage, digestProjects, setDigestProjects, digestSaving, setDigestSaving, digestSending, setDigestSending, notificationRetention, setNotificationRetention, notificationSaving, setNotificationSaving, notificationSettingsReady, setNotificationSettingsReady, users, setUsers, roles, setRoles, permissions, setPermissions, projectMembers, setProjectMembers, memberRoles, setMemberRoles, assignableUsers, setAssignableUsers, membersManageable, setMembersManageable, roleOpen, setRoleOpen, memberOpen, setMemberOpen, userOpen, setUserOpen, resetTarget, setResetTarget, attachStats, setAttachStats, backups, setBackups, backupLoading, setBackupLoading, jsonBackupLoading, setJsonBackupLoading, restoreLoading, setRestoreLoading, auditLogs, setAuditLogs, auditTotal, setAuditTotal, auditPage, setAuditPage, auditFilter, setAuditFilter, automationSettings, setAutomationSettings, sessions, setSessions, auditPanel, setAuditPanel, auditScrollY, setAuditScrollY, aiSaving, setAiSaving, figmaInfo, setFigmaInfo, figmaPat, setFigmaPat, figmaSaving, setFigmaSaving, figmaTesting, setFigmaTesting, figmaTestResult, setFigmaTestResult, user, project, isAdmin, embeddingBaseUrl, chatService, vectorService, restoreInput, formatSize, loadNotificationSettings, saveNotificationSettings, loadDigestSettings, saveDigest, sendDigestNow, loadRagStatus, loadBackups, onBackupNow, onDownloadBackup, onDeleteBackup, loadAuditLogs, loadUsers, loadRoles, createRole, toggleUserStatus, deleteUser, loadProjectMembers, saveProjectMember, removeProjectMember, loadAutomationSettings, saveAutomationSettings, deleteSession, saveAi, loadFigmaInfo, saveFigma, testFigma, rebuildRag, createUser, resetUserPassword, onBackup, onRestore,
  };
}
