/** 接口测试：发送、保存、历史与变量面板、快捷键。 */
import { useEffect, useRef } from 'react';
import { createApiCase, deleteApiCase, readApiHistory, sendApiRequest, updateApiCase } from '../../../entities/api-test';
import { createAutomationScenario } from '../../../entities/automation';
import { errorText } from '../../../shared/lib/errorText';
import { parseFields, parsePairs, type WorkTab } from './apiTestShared';
import type { useApiTestCollection } from './useApiTestCollection';
export function useApiTestSend(collection: ReturnType<typeof useApiTestCollection>) {
  const {
    mainView,
    tabs,
    setTabs,
    setActiveKey,
    environment,
    setSaving,
    setSaveModal,
    setVarsOpen,
    setVarsName,
    canWriteCases,
    blankTab,
    activeTab,
    updateTab,
    loadCases,
    loadHistory,
    project,
    message,
  } = collection;
  /* ---------- 发送 ---------- */

  const requestBodyOf = (t: WorkTab) => {
    if (t.bodyType === 'multipart') return parseFields(t.body);
    if (t.bodyType === 'form') return parsePairs(t.body);
    return t.body;
  };

  const sendTab = async (t: WorkTab, saveHistory = true) => {
    if (!t.url.trim()) {
      message.warning('请输入请求地址');
      return;
    }
    if (t.sending) return;
    updateTab(t.key, { sending: true, sendError: '', historyView: null });
    try {
      const { data } = await sendApiRequest({
        project_id: project?.id,
        case_id: t.caseId,
        name: t.name || '未命名请求',
        method: t.method,
        url: t.url.trim(),
        headers: t.headers.filter((h: any) => h.key.trim() && h.enabled !== false),
        body: requestBodyOf(t),
        body_type: t.bodyType,
        environment,
        assertions: t.assertions.filter((a: any) => a.enabled !== false),
        scripts: t.scripts,
        save_history: saveHistory,
      });
      updateTab(t.key, { sending: false, response: data, respTab: data.result === 'failed' ? 'assertions' : 'body' });
      void loadHistory();
    } catch (e: any) {
      updateTab(t.key, { sending: false, response: null, sendError: errorText(e, '请求失败') });
    }
  };

  /* ---------- 保存 ---------- */

  const casePayload = (t: WorkTab, name: string, description: string, folder: string) => ({
    name: name.trim(),
    method: t.method,
    url: t.url.trim(),
    headers: t.headers.filter((h: any) => h.key.trim() && h.enabled !== false),
    body: t.body,
    body_type: t.bodyType,
    assertions: t.assertions.filter((a: any) => a.kind === 'status' || a.kind === 'body_text' || ((a.kind === 'body' || a.kind === 'header') && !!a.path?.trim())),
    scripts: t.scripts,
    description,
    folder: folder.trim(),
  });

  const persistUpdate = async (t: WorkTab, name?: string, description?: string) => {
    // 只读项目角色：本地拦截并给出可读原因（不把请求发到后端再吃 403）
    if (!canWriteCases) {
      message.warning('当前项目角色为只读，无接口用例维护权限');
      return;
    }
    const nextName = (name ?? t.name).trim();
    if (!nextName) {
      setSaveModal({ open: true, name: t.name, description: t.description, folder: t.folder });
      return;
    }
    if (!t.url.trim()) {
      message.warning('请先填写请求地址');
      return;
    }
    setSaving(true);
    try {
      await updateApiCase(t.caseId as number, casePayload(t, nextName, description ?? t.description, t.folder));
      updateTab(t.key, { name: nextName, description: description ?? t.description, dirty: false });
      message.success('请求已保存');
      void loadCases();
    } finally {
      setSaving(false);
    }
  };

  const persistCreate = async (name: string, description: string, folder: string) => {
    const t = activeTab;
    if (!canWriteCases) {
      message.warning('当前项目角色为只读，无接口用例维护权限');
      return;
    }
    if (!name.trim()) {
      message.warning('请填写用例名称');
      return;
    }
    if (!t.url.trim()) {
      message.warning('请先填写请求地址');
      return;
    }
    setSaving(true);
    try {
      const { data } = await createApiCase({ ...casePayload(t, name, description, folder), project_id: project?.id });
      updateTab(t.key, { caseId: data.id, name: name.trim(), description, folder: folder.trim(), dirty: false });
      setSaveModal((s) => ({ ...s, open: false }));
      message.success('请求已保存到集合');
      void loadCases();
    } finally {
      setSaving(false);
    }
  };

  /** 保存主按钮：未落库或缺名称时弹保存框，否则原地更新。 */
  const saveActive = () => {
    const t = activeTab;
    if (!t.url.trim()) {
      message.warning('请先填写请求地址');
      return;
    }
    if (!t.caseId || !t.name.trim()) setSaveModal({ open: true, name: t.name, description: t.description, folder: t.folder });
    else void persistUpdate(t);
  };

  const saveAutomationAsset = async () => {
    const t = activeTab;
    if (!project?.id || !t.name.trim() || !t.url.trim()) {
      message.warning('请先填写接口名称和地址');
      return;
    }
    try {
      await createAutomationScenario({
        project_id: project.id,
        name: `${t.name.trim()} · 自动化`,
        format: 'api',
        source: JSON.stringify({
          steps: [{
            name: t.name.trim(),
            method: t.method,
            url: t.url.trim(),
            headers: t.headers.filter((h: any) => h.key.trim() && h.enabled !== false),
            body: requestBodyOf(t),
            body_type: t.bodyType,
            assertions: t.assertions.filter((a: any) => a.enabled !== false).map((a: any) => ({
              kind: a.kind, path: a.path, operator: a.operator,
              value: a.kind === 'status' && /^-?\d+$/.test(String(a.value)) ? Number(a.value) : a.value,
            })),
          }],
        }),
      });
      message.success('已保存为接口自动化场景，可到「自动化测试」页执行');
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const deleteCase = async (id: number) => {
    await deleteApiCase(id);
    const rest = tabs.filter((t) => t.caseId !== id);
    const finalTabs = rest.length ? rest : [blankTab()];
    setTabs(finalTabs);
    if (activeTab.caseId === id) setActiveKey(finalTabs[0].key);
    message.success('已删除');
    void loadCases();
  };

  /* ---------- 历史与变量面板 ---------- */

  const openHistory = async (h: any) => {
    try {
      const { data } = await readApiHistory(h.id);
      updateTab(activeTab.key, {
        historyView: {
          id: data.id,
          method: data.method,
          url: data.url,
          result: data.result,
          assertionSummary: data.assertion_summary || '',
          resp: {
            ok: true,
            status: data.status,
            status_text: '',
            duration_ms: data.duration_ms,
            size: data.response_size,
            truncated: false,
            headers: [],
            body_text: data.response_preview || '',
            history_id: data.id,
          },
        },
      });
    } catch {
      message.error('历史响应加载失败');
    }
  };

  /** 打开变量抽屉；不传环境名时看当前生效环境。 */
  const openVars = (name?: string) => {
    const target = name || environment;
    if (!target) return;
    setVarsName(target);
    setVarsOpen(true);
  };

  /* ---------- 快捷键：Ctrl/Cmd+Enter 发送，Ctrl/Cmd+S 保存 ---------- */

  const shortcutRef = useRef<{ send: () => void; save: () => void; active: () => boolean }>({
    send: () => {},
    save: () => {},
    active: () => true,
  });
  shortcutRef.current.send = () => void sendTab(activeTab);
  shortcutRef.current.save = saveActive;
  // 主视图切到「接口定义」后快捷键不再归属调试视图，避免后台标签被静默发送/保存
  shortcutRef.current.active = () => mainView === 'debug';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (!shortcutRef.current.active()) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        shortcutRef.current.send();
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        shortcutRef.current.save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);


  return {
    requestBodyOf, sendTab, casePayload, persistUpdate, persistCreate, saveActive, saveAutomationAsset, deleteCase, openHistory, openVars, shortcutRef,
  };
}
