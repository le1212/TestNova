/** AI 工作台：任务列表、会话引擎宿主、产物持久化与失败分析。 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { App as AntApp } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { useStore } from '../../../entities/session';
import { isSystemAdmin } from '../../../shared/lib/permissions';
import { copyText as copyToClipboard } from '../../../shared/lib/clipboard';
import { GROK_EMOTION } from '../../../shared/ui';
import { createReport, getVersionDetail, listRequirementsLite, listVersions, replaceTestPoints, runFailureAnalysis } from '../api/aiPanel';
import { completeTodoByRef, listAiTodos, listSkills, listVectorJobs, listWorkTasks, updateWorkTask, getWorkTask, deleteWorkTask as requestDeleteWorkTask, forkWorkTask as requestForkWorkTask } from '../../../entities/ai';
import { attachWorkbenchTask, getActiveParseSessionTaskId, getWorkbenchChatSnapshot, isWorkbenchTaskDeleted, mapWorkChatMessages, markWorkbenchTaskDeleted, registerWorkbenchChatHost, resetWorkbenchSession, sendWorkbenchMessage, serializeMsgs, subscribeWorkbenchChat } from '../../../features/ai';
import type { ChatMsg, OpenPageTarget, WorkTask } from '../../../features/ai';
import { agentModeHint, agentModeOptions, decideWorkbenchApproval, mapWorkTask, useChatImages, useWorkTasks } from '../../../features/ai';
import { RESUME_SKILL, withResumeSkill } from '../../../features/ai';
import { useSkillMention } from '../../../features/ai';
import { useAiCaseGeneration } from './useAiCaseGeneration';
import type { CaseGenerationTaskView } from '../../../entities/requirement';

export function useAiWorkbench() {
  const { project, user } = useStore();
  const [aiTodos, setAiTodos] = useState<Array<{ id: number; content: string; status: string }>>([]);
  const [vectorJobs, setVectorJobs] = useState<any[]>([]);
  const [indexBreaker, setIndexBreaker] = useState<{ paused: boolean; streak: number; resumeInMs: number } | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<number | null>(null);
  const { message } = AntApp.useApp();
  // 稳定回调：消息列表是 memo 组件，回调每次新建会让历史消息在流式更新时全部重渲染
  const handleDecideApproval = useCallback((id: string, approved: boolean) => {
    decideWorkbenchApproval(id, approved).catch(() => message.error('审批提交失败，请重试'));
  }, [message]);
  const location = useLocation();
  const [tab, setTab] = useState('assistant');
  const [selectedRequirement, setSelectedRequirement] = useState<number | undefined>();
  // 会话任务列表与「最近活动」刷新由共享 Hook 提供（与悬浮 Agent 抽屉共用同一套数据口径）
  const { workTasks, setWorkTasks, activityNow, upsertCreated, patchTask, removeTask } = useWorkTasks(project?.id);
  const [savingArtifact, setSavingArtifact] = useState(false);
  const [forkingTaskId, setForkingTaskId] = useState<number | null>(null);
  // 状态更新是异步的，双击间隔内用 ref 兜住重复提交
  const forkingRef = useRef(false);
  // 会话引擎是模块级单例：路由切换/组件卸载不会中断进行中的会话，组件只是它的视图订阅者
  const chat = useSyncExternalStore(subscribeWorkbenchChat, getWorkbenchChatSnapshot);
  const { messages, chatLoading, activeTaskId, mode } = chat;
  const canTrustMode = isSystemAdmin(user);
  const modeOptions = agentModeOptions(canTrustMode);
  const modeHint = agentModeHint(mode);
  // host 回调经由 ref 读取最新值，只需注册一次
  const latestRef = useRef<{ project: typeof project; artifactSummary: () => string }>({ project, artifactSummary: () => '' });

  useEffect(() => {
    const state = location.state as any;
    if (state?.action === 'analyze-failures') {
      setTab('assistant');
      setTimeout(() => runAnalyze(state.roundId), 100);
    }
  }, [location.state]);

  useEffect(() => {
    if (!project) return;
    listAiTodos(project.id).then(({ data }) => setAiTodos(Array.isArray(data) ? data : [])).catch(() => undefined);
    listVectorJobs(project.id).then(({ data }) => { setVectorJobs(data.jobs || []); setIndexBreaker(data.breaker || null); }).catch(() => undefined);
    // 仅用于校验选中 id 合法性：lite 模式拿 id 列表即可，全量模式会把每份文档原文都拉回来
    listRequirementsLite(project.id).then(({ data }) => {
      setSelectedRequirement((current) => current && data.some((item: any) => item.id === current) ? current : data[0]?.id);
    });
  }, [project?.id]);

  useEffect(() => {
    if (!project) return;
    // 切换了项目：跨项目会话没有延续意义，直接重置（进行中的会话会被中止）
    const initial = getWorkbenchChatSnapshot();
    if (initial.sessionProjectId && initial.sessionProjectId !== project.id) {
      resetWorkbenchSession();
      setPoints([]);
      setGenCases([]);
      setAnalysis(null);
      setReportDraft(null);
    }
    listWorkTasks(project.id).then(({ data }) => {
      const nextTasks = (data || []).map(mapWorkTask);
      setWorkTasks(nextTasks);
      // 有进行中/未展示完的会话时优先恢复会话现场，不再自动打开最近任务
      const current = getWorkbenchChatSnapshot();
      if (current.chatLoading || current.messages.length || current.activeTaskId) {
        if (current.activeTaskId && !nextTasks.some((task: WorkTask) => task.id === current.activeTaskId)) {
          getWorkTask(current.activeTaskId).then(({ data: taskData }) => {
            setWorkTasks((prev) => prev.some((task) => task.id === taskData.id) ? prev : [mapWorkTask(taskData), ...prev]);
          }).catch(() => undefined);
        }
        return;
      }
      if (nextTasks[0]) void openWorkTask(nextTasks[0]);
    });
  }, [project?.id]);

  /* ---------- 助手对话 ---------- */
  const [input, setInput] = useState('');
  // 图片附件：粘贴 / 拖拽 / 点击上传，随下一条消息发送
  const chatImages = useChatImages({
    projectId: project?.id,
    disabled: chatLoading,
    onError: (text) => message.error(text),
  });
  // open_page 的弹窗被浏览器拦截时（SSE 回调不属于用户手势），降级为可点击的手动打开入口
  const [blockedOpen, setBlockedOpen] = useState<OpenPageTarget | null>(null);
  const messagesRef = useRef<ChatMsg[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const persistenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistenceQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => { messagesRef.current = messages; }, [messages]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: chatLoading ? 'auto' : 'smooth' });
  }, [messages]);

  const deleteWorkTask = async (id: number) => {
    const wasActive = activeTaskId === id;
    markWorkbenchTaskDeleted(id);
    try {
      await deleteWorkTask(id);
    } catch (err: any) {
      // 任务已被删过（如重复确认）时后端返回 404：直接从列表移除即可，不再报错
      if (err?.response?.status !== 404) {
        message.error('删除失败，请重试');
        return;
      }
    }
    removeTask(id);
    if (wasActive) {
      // 删除的是当前打开的会话：对话已由 markWorkbenchTaskDeleted 清空，这里清产物区
      setPoints([]);
      setGenCases([]);
      setAnalysis(null);
      setReportDraft(null);
    }
    message.success('会话已删除');
  };

  /** 以当前会话为起点复制一份新会话；复制成功后直接打开副本，原会话保持不变。 */
  const forkWorkTask = async (task: WorkTask) => {
    if (chatLoading) {
      message.info('当前会话正在进行，请等待完成或点击停止后再复制');
      return;
    }
    if (forkingRef.current) return;
    forkingRef.current = true;
    setForkingTaskId(task.id);
    try {
      const { data } = await requestForkWorkTask(task.id);
      const forked = mapWorkTask(data);
      upsertCreated(forked);
      const opened = await openWorkTask(forked);
      if (opened) message.success('已创建会话副本');
    } catch {
      message.error('创建会话副本失败，请重试');
    } finally {
      forkingRef.current = false;
      setForkingTaskId(null);
    }
  };

  const completeRefTodos = (ref: string) => {
    if (!project) return;
    completeTodoByRef(project.id, ref)
      .then(({ data }) => {
        if (data.completed > 0) {
          message.info(`已自动完成 ${data.completed} 条关联待办`);
          listAiTodos(project.id).then(({ data: todos }) => setAiTodos(Array.isArray(todos) ? todos : [])).catch(() => undefined);
        }
      })
      .catch(() => undefined);
  };

  const gen = useAiCaseGeneration({ projectId: project?.id, message, completeRefTodos });
  const {
    extractOpen,
    setExtractOpen,
    extractInput,
    setExtractInput,
    extracting,
    points,
    setPoints,
    genOpen,
    setGenOpen,
    genPoints,
    setGenPoints,
    genLoading,
    genCases,
    setGenCases,
    genTaskId,
    genProgress,
    precheck,
    setPrecheck,
    genCount,
    setGenCount,
    genStyle,
    setGenStyle,
    genTemplateId,
    setGenTemplateId,
    genTemplates,
    genModule,
    setGenModule,
    genEndpoints,
    setGenEndpoints,
    modules,
    endpointOptions,
    runExtract,
    cancelGenTask,
    runGenerate,
    importGenCases,
    genCaseColumns,
  } = gen;

  /* ---------- 分析失败 ---------- */
  const [rounds, setRounds] = useState<any[]>([]);
  const [analysis, setAnalysis] = useState<any>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [selectedRound, setSelectedRound] = useState<number | null>(null);
  const [reportDraft, setReportDraft] = useState<{ name: string; summary: string; content: string } | null>(null);

  const currentArtifact = () => ({ points, genCases, analysis, reportDraft, selectedRequirement, selectedRound });
  const artifactSummary = () => {
    if (reportDraft) return `测试报告草稿：${reportDraft.name}`;
    if (genCases.length) return `已生成 ${genCases.length} 条用例草稿`;
    if (points.length) return `已生成 ${points.length} 个测试点草稿`;
    if (analysis) return `已完成 ${analysis.bug_reports?.length || 0} 项失败分析`;
    return '';
  };
  latestRef.current = { project, artifactSummary };

  const persistWorkTask = (taskId: number, status?: WorkTask['status'], includeMemory = false) => {
    const taskMessages = messagesRef.current.map((message) => ({ ...message, toolCalls: message.toolCalls?.map((call) => ({ ...call })) }));
    const assistantText = [...taskMessages].reverse().find((item) => item.role === 'assistant' && item.content.trim())?.content.trim() || '';
    const artifact = currentArtifact();
    const summary = artifact.reportDraft ? `测试报告草稿：${artifact.reportDraft.name}`
      : artifact.genCases?.length ? `已生成 ${artifact.genCases.length} 条用例草稿`
      : artifact.points?.length ? `已生成 ${artifact.points.length} 个测试点草稿`
      : artifact.analysis ? `已完成 ${artifact.analysis.bug_reports?.length || 0} 项失败分析` : artifactSummary();
    const memory = includeMemory ? [summary, assistantText.slice(0, 3000)].filter(Boolean).join('\n\n') : undefined;
    const persist = async () => {
      // 任务已删除时跳过持久化，避免对已删任务 PUT 触发 404 提示
      if (isWorkbenchTaskDeleted(taskId)) return;
      const { data } = await updateWorkTask(taskId, {
        status,
        messages: serializeMsgs(taskMessages),
        artifact_data: artifact,
        artifact_summary: summary,
        memory_summary: memory,
      });
      setWorkTasks((previous) => previous.map((task) => task.id === taskId ? {
        ...task,
        status: data.status,
        updatedAt: data.updated_at,
        finishedAt: data.finished_at,
        artifactData: data.artifact_data,
      } : task));
    };
    const next = persistenceQueueRef.current.then(persist, persist);
    persistenceQueueRef.current = next.catch(() => undefined);
    return next;
  };

  const openWorkTask = async (task: WorkTask): Promise<boolean> => {
    if (isWorkbenchTaskDeleted(task.id)) return false;
    // 会话进行中不允许切换任务，避免流式增量写到别的会话里
    if (chatLoading) {
      message.info('当前会话正在进行，请等待完成或点击停止后再切换');
      return false;
    }
    // 该会话正被 AI 助手侧栏（页面内抽屉）持有：接管会造成两侧双写同一段对话
    if (getActiveParseSessionTaskId() === task.id) {
      message.info('该会话正在页面内的 AI 助手侧栏中进行，请先在侧栏停止或开启新对话');
      return false;
    }
    const { data } = await getWorkTask(task.id);
    // 待发送图片属于上一段输入，切换会话时清掉，避免误带到别的会话
    chatImages.clear();
    const attached = attachWorkbenchTask(task.id, mapWorkChatMessages(data.messages));
    if (!attached) return false;
    const artifact = data.task.artifact_data || {};
    setPoints(artifact.points || []);
    setGenCases(artifact.genCases || []);
    setAnalysis(artifact.analysis || null);
    setReportDraft(artifact.reportDraft || null);
    setSelectedRequirement(artifact.selectedRequirement || undefined);
    setSelectedRound(artifact.selectedRound || null);
    return true;
  };

  useEffect(() => {
    if (!activeTaskId || chatLoading) return;
    if (persistenceTimerRef.current) clearTimeout(persistenceTimerRef.current);
    const activeTask = workTasks.find((task) => task.id === activeTaskId);
    persistenceTimerRef.current = setTimeout(() => { void persistWorkTask(activeTaskId, undefined, activeTask?.status === 'completed'); }, 500);
    return () => { if (persistenceTimerRef.current) clearTimeout(persistenceTimerRef.current); };
  }, [messages, points, genCases, analysis, reportDraft, activeTaskId, chatLoading, workTasks]);

  // 会话引擎的宿主回调：注册一次，回调经 latestRef 读取最新的项目与产物摘要
  useEffect(() => {
    registerWorkbenchChatHost({
      getProjectId: () => latestRef.current.project?.id,
      getArtifactSummary: () => latestRef.current.artifactSummary(),
      onOpenBlocked: setBlockedOpen,
      onTaskCreated: (task) => {
        upsertCreated(task);
        // 新会话不继承上一任务的产物草稿
        setPoints([]);
        setGenCases([]);
        setAnalysis(null);
        setReportDraft(null);
      },
      onTaskUpdated: patchTask,
    });
    return () => registerWorkbenchChatHost(null);
  }, []);

  useEffect(() => {
    if (!project) return;
    listVersions(project.id).then(async ({ data }) => {
      const all: any[] = [];
      for (const v of data) {
        const { data: vd } = await getVersionDetail(v.id);
        all.push(...vd.rounds.map((r: any) => ({ ...r, version_name: v.name })));
      }
      setRounds(all);
      if (all.length) setSelectedRound(all[all.length - 1].id);
    });
  }, [project?.id]);

  const runAnalyze = async (roundId?: number) => {
    const rid = roundId ?? selectedRound;
    if (!rid) {
      message.info('暂无执行轮次');
      return;
    }
    setAnalyzing(true);
    setAnalysis(null);
    try {
      const response = await runFailureAnalysis({
        input: { round_id: rid },
      });
      const data = response.data.data;
      setAnalysis(data);
      if (!data.bug_reports?.length) message.info('该轮次没有失败用例');
    } catch {
      // 全局拦截器已弹错；这里补状态语义，区分「无失败用例」与「请求失败」
      setAnalysis(null);
    } finally {
      setAnalyzing(false);
    }
  };

  const runWorkTask = () => {
    if (!project || chatLoading || extracting || genLoading || analyzing || chatImages.uploading) return;
    if (!input.trim() && !chatImages.readyImages.length) return;
    const text = input;
    const images = chatImages.readyImages;
    setInput('');
    setResumeOpen(false);
    // 已发送图片归消息所有，只清理本地待发列表（服务端文件随消息保留）
    chatImages.clear();
    // 会话引擎负责任务创建/复用、流式回合与落库；离开页面后回合继续进行
    void sendWorkbenchMessage(text, images);
  };

  const buildReportDraft = (result: any, round: any) => {
    const reports = result?.bug_reports || [];
    const name = `${round?.version_name || '当前版本'} ${round?.name || '测试'}报告`;
    const summary = reports.length ? `本轮识别 ${reports.length} 项失败风险与缺陷建议。` : '本轮未识别到需要跟进的失败用例。';
    const content = [
      `# ${name}`,
      '',
      `## 摘要`,
      summary,
      '',
      '## AI 分析结果',
      reports.length ? reports.map((item: any, index: number) => [
        `### ${index + 1}. ${item.title || '待确认问题'}`,
        `- 严重程度：${item.severity || '待评估'}`,
        `- 复现步骤：${(item.reproduction_steps || []).join('；') || '待补充'}`,
        `- 预期结果：${item.expected || '待补充'}`,
        `- 实际结果：${item.actual || '待补充'}`,
        `- 建议：${item.suggestion || '待补充'}`,
        '',
      ].join('\n')).join('\n') : '暂无失败项。',
    ].join('\n');
    return { name, summary, content };
  };

  // 产物写入成功后，自动完成指向该产物的待办（AI↔用户协作闭环）


  const saveTestPointArtifact = async () => {
    if (!project || !selectedRequirement || !points.length) {
      message.warning('请选择需求文档并先生成测试点');
      return;
    }
    setSavingArtifact(true);
    try {
      const payload = points.map((point) => ({ title: point.title || point.point, category: point.category, detail: point.detail || '', source: 'ai' }));
      const { data } = await replaceTestPoints({ project_id: project.id, requirement_id: selectedRequirement, points: payload });
      setPoints(data.points || points);
      message.success(`已写入需求管理：${data.count} 个测试点`);
      completeRefTodos('test_points');
    } finally {
      setSavingArtifact(false);
    }
  };

  const saveReportArtifact = async () => {
    if (!project || !reportDraft) return;
    setSavingArtifact(true);
    try {
      const { data } = await createReport({
        project_id: project.id,
        round_id: selectedRound || undefined,
        name: reportDraft.name,
        summary: reportDraft.summary,
        content: reportDraft.content,
      });
      message.success(`已保存到测试报告（#${data.id}）`);
      completeRefTodos('report');
    } finally {
      setSavingArtifact(false);
    }
  };

  // 会话输入框的 / 技能联想需要技能清单（Skills 标签页自有编辑状态）
  const [skills, setSkills] = useState<any[]>([]);
  useEffect(() => {
    listSkills(project?.id).then(({ data }) => setSkills(data)).catch(() => setSkills([]));
  }, [project?.id]);

  // 会话输入框的 / 技能联想（/resume 伪技能置顶，选中弹出历史会话恢复面板）
  const skillMention = useSkillMention(input, withResumeSkill(skills));
  const [resumeOpen, setResumeOpen] = useState(false);
  const applySkillPick = (name: string) => {
    if (name === RESUME_SKILL.name) {
      setResumeOpen(true);
      // /resume 不作为引用令牌留在消息里，摘除后打开恢复面板
      return skillMention.remove();
    }
    return skillMention.apply(name);
  };

  const resumeWorkTask = async (id: number) => {
    setResumeOpen(false);
    if (activeTaskId === id) {
      message.info('该会话已在当前对话中');
      return;
    }
    const task = workTasks.find((item) => item.id === id);
    if (!task) return;
    if (await openWorkTask(task)) message.success('已恢复历史对话');
  };

  /* 空态小球「撸球」彩蛋：点 1~3 次害羞，第 4 次惊讶，之后生气；停手 4 秒回落开心 */
  const [petCount, setPetCount] = useState(0);
  const petEmotion = petCount === 0 ? GROK_EMOTION.happy
    : petCount <= 3 ? GROK_EMOTION.shy
    : petCount === 4 ? GROK_EMOTION.surprised
    : GROK_EMOTION.angry;
  useEffect(() => {
    if (!petCount) return;
    const timer = setTimeout(() => setPetCount(0), 4000);
    return () => clearTimeout(timer);
  }, [petCount]);

  /* 空态小球跟随输入状态：聚焦输入框→等待输入；已输入内容→接收任务；未聚焦且为空时走撸球彩蛋 */
  const [inputFocused, setInputFocused] = useState(false);
  const emptyBallEmotion = input.trim()
    ? GROK_EMOTION.taskReceived
    : inputFocused ? GROK_EMOTION.awaitInput : petEmotion;

  const copyText = (t: string) => {
    void copyToClipboard(t);
    message.success('已复制');
  };


  return {
    aiTodos, setAiTodos, vectorJobs, setVectorJobs, indexBreaker, setIndexBreaker, retryingJobId, setRetryingJobId, tab, setTab, selectedRequirement, setSelectedRequirement, savingArtifact, setSavingArtifact, forkingTaskId, setForkingTaskId, input, setInput, blockedOpen, setBlockedOpen, rounds, setRounds, analysis, setAnalysis, analyzing, setAnalyzing, selectedRound, setSelectedRound, reportDraft, setReportDraft, skills, setSkills, resumeOpen, setResumeOpen, petCount, setPetCount, inputFocused, setInputFocused, handleDecideApproval, location, forkingRef, chat, canTrustMode, modeOptions, modeHint, latestRef, chatImages, messagesRef, scrollRef, persistenceTimerRef, persistenceQueueRef, deleteWorkTask, forkWorkTask, completeRefTodos, gen, currentArtifact, artifactSummary, persistWorkTask, openWorkTask, runAnalyze, runWorkTask, buildReportDraft, saveTestPointArtifact, saveReportArtifact, skillMention, applySkillPick, resumeWorkTask, petEmotion, emptyBallEmotion, copyText, extractOpen, setExtractOpen, extractInput, setExtractInput, extracting, points, setPoints, genOpen, setGenOpen, genPoints, setGenPoints, genLoading, genCases, setGenCases, genTaskId, genProgress, precheck, setPrecheck, genCount, setGenCount, genStyle, setGenStyle, genTemplateId, setGenTemplateId, genTemplates, genModule, setGenModule, genEndpoints, setGenEndpoints, modules, endpointOptions, runExtract, cancelGenTask, runGenerate, importGenCases, genCaseColumns,
    project, user, message, workTasks, setWorkTasks, activityNow, upsertCreated, patchTask, removeTask, messages, chatLoading, activeTaskId, mode,
  };
}
