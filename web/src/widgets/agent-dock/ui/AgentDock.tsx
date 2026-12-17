/**
 * 悬浮 AI 助手入口（Agent Dock）：悬浮按钮 + 就地唤起的 Agent 抽屉。
 * 仅在路由白名单页面（用例详情、用例执行页）挂载，作为 AI 工作台页之外的轻量入口：
 * - 按钮：可拖动（5px 位移阈值区分点击与拖动），未拖动时吸附右侧边缘，位置按浏览器记忆；
 *   10s 无交互淡至半透明（悬停恢复；抽屉打开 / 会话进行中 / 有未读回复时不淡出）；
 *   双击归位到默认吸附点。
 * - 抽屉：覆盖式右侧抽屉，复用 AI 工作台会话引擎（workbenchChat 单例），
 *   与工作台共享同一会话与任务列表；发送时自动携带当前页面上下文（page_context）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, App as AntApp, Button, Drawer, Segmented, Tag, Tooltip } from 'antd';
import { PlusOutlined, PictureOutlined } from '@ant-design/icons';
import { useLocation } from 'react-router-dom';
import { getWorkTask, listSkills } from '../../../entities/ai';
import { getCaseBrief } from '../api/agentDock';
import { dockRouteContext } from '../../../shared/lib/dockRoute';
import { useStore } from '../../../entities/session';
import { isSystemAdmin } from '../../../shared/lib/permissions';
import {
  agentModeHint,
  agentModeOptions,
  enterToSend,
  formatActivityTime,
} from '../../../features/ai';
import type { OpenPageTarget } from '../../../features/ai';
import { CHAT_IMAGE_MAX_COUNT } from '../../../features/ai';
import { useChatImages } from '../../../features/ai';
import {
  attachWorkbenchTask,
  decideWorkbenchApproval,
  getWorkbenchChatSnapshot,
  mapWorkChatMessages,
  registerWorkbenchChatHost,
  resetWorkbenchSession,
  sendWorkbenchMessage,
  setWorkbenchMode,
  startNewWorkbenchChat,
  stopWorkbenchChat,
  subscribeWorkbenchChat,
} from '../../../features/ai';
import type { AiChatMode } from '../../../features/ai';
import { useWorkTasks } from '../../../features/ai';
import { getActiveParseSessionTaskId } from '../../../features/ai';
import { WorkChatMessage } from '../../../features/ai';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { ChatImageTray } from '../../../features/ai';
import { SkillSuggest, useSkillMention } from '../../../features/ai';
import { RESUME_SKILL, ResumeSuggest, withResumeSkill } from '../../../features/ai';

/** 按钮边长（px） */
const DOCK_SIZE = 40;
/** 视口边缘安全间距（px） */
const EDGE_GAP = 8;
/** 无交互多少毫秒后按钮淡至半透明 */
const IDLE_DIM_MS = 10_000;
/** 拖动位移阈值（px）：小于该值的指针位移视为点击，不触发拖动 */
const DRAG_THRESHOLD_PX = 5;
/** 位置记忆的 localStorage 键 */
const DOCK_POS_STORAGE_KEY = 'tcm_agent_dock_pos';
/** Agent 抽屉宽度（px），与 agent-dock.css 中 .agent-drawer 的宽度保持一致 */
const DOCK_DRAWER_WIDTH = 440;

interface DockPos {
  x: number;
  y: number;
}

/** 默认吸附位：右侧边缘贴边、垂直约 42% 高度处（避开顶部操作条与底部滚动热区）。 */
function defaultDockPos(): DockPos {
  return {
    x: window.innerWidth - DOCK_SIZE,
    y: Math.round(window.innerHeight * 0.42),
  };
}

function clampDockPos(pos: DockPos): DockPos {
  return {
    x: Math.min(Math.max(pos.x, 0), window.innerWidth - DOCK_SIZE),
    y: Math.min(Math.max(pos.y, EDGE_GAP), window.innerHeight - DOCK_SIZE - EDGE_GAP),
  };
}

function readSavedDockPos(): DockPos | null {
  try {
    const raw = localStorage.getItem(DOCK_POS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return clampDockPos({ x: Number(parsed.x), y: Number(parsed.y) });
    }
  } catch {
    // 记忆损坏时按默认吸附位处理
  }
  return null;
}

/** 清除位置记忆（localStorage 不可用时静默忽略，不影响本次会话内的位置） */
function clearDockPosMemory(): void {
  try {
    localStorage.removeItem(DOCK_POS_STORAGE_KEY);
  } catch {
    // 忽略记忆清理失败
  }
}

export default function AgentDock() {
  const location = useLocation();
  const { project, user } = useStore();
  const { message } = AntApp.useApp();
  // 稳定回调：消息列表是 memo 组件，回调每次新建会让历史消息在流式更新时全部重渲染
  const handleDecideApproval = useCallback((id: string, approved: boolean) => {
    decideWorkbenchApproval(id, approved).catch(() => message.error('审批提交失败，请重试'));
  }, [message]);

  /* ---------- 路由白名单：用例详情、用例执行页（判定与外壳共用 shared/lib/dockRoute） ---------- */
  const { caseId, roundId } = useMemo(() => dockRouteContext(location.pathname), [location.pathname]);
  const onWhitelist = caseId !== null || roundId !== null;

  /* ---------- 路由变化即收起抽屉：抽屉属于一次页面访问的覆盖层，进入新页面由用户手动打开。
     会话本身在模块级引擎中保留，重新打开即恢复历史。挂载时的首次执行是无害的同值写入。 ---------- */
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  /* ---------- 会话引擎订阅（模块级单例，与 AI 工作台共享同一会话） ---------- */
  const chat = useSyncExternalStore(subscribeWorkbenchChat, getWorkbenchChatSnapshot);
  const { messages, chatLoading, activeTaskId, mode } = chat;
  const canTrustMode = isSystemAdmin(user);
  const modeOptions = agentModeOptions(canTrustMode);
  const modeHint = agentModeHint(mode);
  const tasks = useWorkTasks(project?.id);
  const [input, setInput] = useState('');
  const [blockedOpen, setBlockedOpen] = useState<OpenPageTarget | null>(null);
  const [skills, setSkills] = useState<any[]>([]);
  const [resumeOpen, setResumeOpen] = useState(false);

  /* ---------- 页面上下文：用例标题懒加载，随消息发送注入 page_context ---------- */
  const [caseTitle, setCaseTitle] = useState('');
  useEffect(() => {
    if (caseId === null) {
      setCaseTitle('');
      return;
    }
    let alive = true;
    getCaseBrief(caseId)
      .then(({ data }) => { if (alive) setCaseTitle(data?.title || ''); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [caseId]);

  const chatPageContext = useMemo(() => {
    if (caseId !== null) return { page: 'case_detail', case_id: caseId, case_title: caseTitle || undefined };
    if (roundId !== null) return { page: 'case_execute', round_id: roundId };
    return undefined;
  }, [caseId, caseTitle, roundId]);

  let contextLabel = '';
  if (caseId !== null) contextLabel = `用例 #${caseId}${caseTitle ? ` · ${caseTitle}` : ''}`;
  else if (roundId !== null) contextLabel = `执行轮次 #${roundId}`;

  /* ---------- 项目 / 技能数据：白名单入口只保留轻量按钮，首次打开抽屉才加载 ---------- */
  useEffect(() => {
    if (!onWhitelist || !drawerOpen || !project) return;
    // 切换项目：跨项目会话没有延续意义，直接重置（进行中的会话会被中止）
    const snapshot = getWorkbenchChatSnapshot();
    if (snapshot.sessionProjectId && snapshot.sessionProjectId !== project.id) {
      resetWorkbenchSession();
    }
    void tasks.load();
    let alive = true;
    listSkills(project.id)
      .then(({ data }) => { if (alive) setSkills(data); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [drawerOpen, onWhitelist, project?.id]);

  /* ---------- 会话引擎宿主回调（白名单挂载期间持有，与 /ai 页面的 AiPanel 互斥接管） ---------- */
  const latestProjectRef = useRef(project);
  latestProjectRef.current = project;
  // 依赖 onWhitelist：从 /ai 返回白名单页时 AiPanel 卸载已把宿主置空，
  // 这里必须重新注册；React 同一提交内「先卸载清理、后新建 effect」保证交接不互相覆盖。
  useEffect(() => {
    if (!onWhitelist) return;
    // upsertCreated / patchTask 是 useCallback([]) 的稳定引用，可直接注册
    registerWorkbenchChatHost({
      getProjectId: () => latestProjectRef.current?.id,
      onOpenBlocked: setBlockedOpen,
      onTaskCreated: tasks.upsertCreated,
      onTaskUpdated: tasks.patchTask,
    });
    return () => registerWorkbenchChatHost(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onWhitelist]);

  /* ---------- 抽屉内滚动跟随 ---------- */
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: chatLoading ? 'auto' : 'smooth' });
  }, [messages]);

  /* ---------- 未读回复：抽屉关闭期间引擎产生新消息即点亮徽标，打开抽屉即清除 ---------- */
  const [hasUnread, setHasUnread] = useState(false);
  const seenMessagesRef = useRef(0);
  useEffect(() => {
    if (drawerOpen) {
      seenMessagesRef.current = messages.length;
      setHasUnread(false);
      return;
    }
    if (!chatLoading && messages.length > seenMessagesRef.current) setHasUnread(true);
    seenMessagesRef.current = messages.length;
  }, [chatLoading, drawerOpen, messages.length]);

  /* ---------- 闲置半透明：10s 无交互淡出；抽屉打开 / 会话进行中 / 有未读时不淡出 ---------- */
  const [dimmed, setDimmed] = useState(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armIdleTimer = useCallback(() => {
    setDimmed(false);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => {
      // 页面不可见期间暂停计时，回到可见后重新计满 10s
      if (document.hidden) {
        armIdleTimer();
        return;
      }
      // 闲置淡出的同时自动吸附回右侧默认位（半透明态 = 未拖动态），并清除位置记忆
      setDimmed(true);
      clearDockPosMemory();
      setPos(defaultDockPos());
    }, IDLE_DIM_MS);
  }, []);

  useEffect(() => {
    if (drawerOpen || chatLoading || hasUnread) {
      setDimmed(false);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      return;
    }
    armIdleTimer();
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    };
  }, [armIdleTimer, chatLoading, drawerOpen, hasUnread]);

  /* ---------- 按钮位置：默认吸附右侧，拖动后按浏览器记忆，resize 收回视口内 ---------- */
  const [pos, setPos] = useState<DockPos>(() => readSavedDockPos() || defaultDockPos());
  useEffect(() => {
    const onResize = () => setPos(clampDockPos);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  const onDockPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    };
    armIdleTimer();
  };

  const onDockPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      state.moved = true;
      setDragging(true);
    }
    setPos(clampDockPos({ x: state.origX + dx, y: state.origY + dy }));
  };

  const onDockPointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    setDragging(false);
    if (state.moved) {
      setPos((current) => {
        try {
          localStorage.setItem(DOCK_POS_STORAGE_KEY, JSON.stringify(current));
        } catch {
          // 存不进记忆不影响本次会话内的位置
        }
        return current;
      });
      armIdleTimer();
      return;
    }
    // 位移在阈值内：视为点击，开合抽屉
    setDrawerOpen((open) => !open);
  };

  const onDockDoubleClick = () => {
    // 双击归位：清除位置记忆并回到默认吸附点（抽屉开合由两次单击的 toggle 完成，互不冲突）
    if (drawerOpen) return;
    clearDockPosMemory();
    setPos(defaultDockPos());
  };

  // 键盘触发的 click（detail === 0）也可开合抽屉；鼠标开合由 pointerup 统一处理
  const onDockClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail === 0) setDrawerOpen((open) => !open);
  };

  /* ---------- 输入与发送（与 AI 工作台同一会话引擎、同一输入交互口径） ---------- */
  const chatImages = useChatImages({
    projectId: project?.id,
    disabled: chatLoading,
    onError: (text) => message.error(text),
  });
  const skillMention = useSkillMention(input, withResumeSkill(skills));

  const resumeWorkTask = async (id: number) => {
    setResumeOpen(false);
    if (activeTaskId === id) {
      message.info('该会话已在当前对话中');
      return;
    }
    // 该会话正被 AI 助手侧栏（页面内抽屉）持有：接管会造成两侧双写同一段对话
    if (getActiveParseSessionTaskId() === id) {
      message.info('该会话正在页面内的 AI 助手侧栏中进行，请先在侧栏停止或开启新对话');
      return;
    }
    if (chatLoading) {
      message.info('当前会话正在进行，请等待完成或点击停止后再切换');
      return;
    }
    try {
      const { data } = await getWorkTask(id);
      chatImages.clear();
      const attached = attachWorkbenchTask(id, (data.messages || []).map((item: any) => ({
        role: item.role,
        content: item.content,
        images: Array.isArray(item.images) && item.images.length ? item.images : undefined,
        toolCalls: item.toolCalls || [],
        createdAt: item.createdAt,
      })));
      if (!attached) return;
      message.success('已恢复历史对话');
    } catch {
      message.error('会话读取失败，请重试');
    }
  };

  const runSend = () => {
    if (!project || chatLoading || chatImages.uploading) return;
    if (!input.trim() && !chatImages.readyImages.length) return;
    const text = input;
    const images = chatImages.readyImages;
    setInput('');
    setResumeOpen(false);
    // 已发送图片归消息所有，只清理本地待发列表（服务端文件随消息保留）
    chatImages.clear();
    // 会话引擎负责任务创建/复用、流式回合与落库；离开页面后回合继续进行
    void sendWorkbenchMessage(text, images, chatPageContext);
  };

  /* ---------- 白名单外与无项目时不上屏（hooks 已全部执行完毕，此处返回安全） ---------- */
  if (!onWhitelist || !project) return null;

  // 抽屉打开时若按钮被抽屉面板覆盖（面板宽 440px 自右缘滑出），临时吸附到抽屉左缘，
  // 保证「点按钮开合」始终可用；不覆盖用户记忆的拖动位置，收起抽屉后原位恢复。
  const drawerLeft = window.innerWidth - DOCK_DRAWER_WIDTH;
  const effectivePos = drawerOpen && pos.x + DOCK_SIZE > drawerLeft
    ? { x: drawerLeft - DOCK_SIZE, y: pos.y }
    : pos;

  return (
    <>
      <button
        type="button"
        className={[
          'agent-dock-btn',
          dimmed ? 'is-dimmed' : '',
          dragging ? 'is-dragging' : '',
          drawerOpen ? 'is-open' : '',
          chatLoading ? 'is-running' : '',
        ].filter(Boolean).join(' ')}
        style={{ left: effectivePos.x, top: effectivePos.y }}
        aria-label="打开 AI 助手"
        title={drawerOpen ? '收起 AI 助手（双击可归位按钮）' : '打开 AI 助手（可拖动，双击归位）'}
        onPointerDown={onDockPointerDown}
        onPointerMove={onDockPointerMove}
        onPointerUp={onDockPointerUp}
        onDoubleClick={onDockDoubleClick}
        onClick={onDockClick}
      >
        <GrokBall emotion={chatLoading ? GROK_EMOTION.agentBusy : GROK_EMOTION.standby} size={38} lite />
        {hasUnread && <span className="agent-dock-dot" aria-hidden="true" />}
      </button>

      <Drawer
        className="agent-drawer"
        placement="right"
        width={440}
        mask={false}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        destroyOnHidden={false}
        title={
          <div className="agent-drawer-title">
            <GrokBall emotion={chatLoading ? GROK_EMOTION.agentBusy : GROK_EMOTION.standby} size={22} lite />
            <strong>AI 助手</strong>
            {contextLabel && <Tag className="agent-drawer-context" title={contextLabel}>{contextLabel}</Tag>}
            <Tooltip title={chatLoading ? '会话进行中，请先停止' : '新建会话'}>
              <Button
                type="text"
                size="small"
                aria-label="新建会话"
                icon={<PlusOutlined />}
                disabled={chatLoading}
                onClick={() => {
                  if (startNewWorkbenchChat()) { setInput(''); chatImages.clear(); }
                  else message.info('会话进行中，请先停止或等待完成');
                }}
              />
            </Tooltip>
          </div>
        }
      >
        <div ref={scrollRef} className="agent-drawer-messages">
          {!messages.length && (
            <div className="agent-drawer-empty">
              <GrokBall emotion={GROK_EMOTION.happy} size={96} label="AI 小球" />
              <span>就地提问、检索与协同处理当前用例的工作</span>
            </div>
          )}
          {messages.map((m, index) => {
            const streaming = chatLoading && index === messages.length - 1 && m.role === 'assistant';
            const pending = streaming && !m.content && !m.toolCalls?.length;
            return (
              <WorkChatMessage
                key={index}
                role={m.role}
                content={m.content}
                images={m.images}
                timeIso={m.createdAt}
                timeText={formatActivityTime(m.createdAt)}
                pending={pending}
                streaming={streaming}
                toolCalls={m.toolCalls}
                approvals={m.approvals}
                onDecideApproval={handleDecideApproval}
              />
            );
          })}
        </div>
        <div className="agent-drawer-input">
          {blockedOpen && (
            <Alert
              className="ai-open-blocked"
              type="warning"
              showIcon
              closable
              message={`浏览器拦截了自动打开的新标签页：${blockedOpen.label || blockedOpen.url}`}
              action={
                <Button
                  size="small"
                  type="primary"
                  onClick={() => {
                    window.open(blockedOpen.url, '_blank');
                    setBlockedOpen(null);
                  }}
                >
                  打开页面
                </Button>
              }
              onClose={() => setBlockedOpen(null)}
            />
          )}
          <div
            className="chat-input-shell"
            onPaste={chatImages.handlePaste}
            onDragEnter={chatImages.handleDragEnter}
            onDragOver={chatImages.handleDragOver}
            onDragLeave={chatImages.handleDragLeave}
            onDrop={chatImages.handleDrop}
          >
            <ChatImageTray
              images={chatImages.images}
              dragActive={chatImages.dragActive}
              disabled={chatLoading}
              max={CHAT_IMAGE_MAX_COUNT}
              onRemove={chatImages.remove}
              onPick={chatImages.openPicker}
            />
            <textarea
              className="agent-drawer-textarea"
              value={input}
              placeholder="描述当前用例相关的测试工作，输入 / 可引用技能或恢复历史对话"
              onChange={(e) => { setInput(e.target.value); skillMention.sync(e.target); }}
              onSelect={(e) => skillMention.sync(e.target as HTMLTextAreaElement)}
              onBlur={() => { skillMention.close(); setResumeOpen(false); }}
              onKeyDown={(e) => {
                if (resumeOpen && e.key === 'Escape') { setResumeOpen(false); return; }
                if (skillMention.open && skillMention.matches.length) {
                  if (e.key === 'Escape') { skillMention.close(); return; }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    // 联想打开时 Enter 先选首个技能（/resume 则弹出恢复面板），再输入才发送
                    e.preventDefault();
                    const name = skillMention.matches[0].name;
                    if (name === RESUME_SKILL.name) { setResumeOpen(true); setInput(skillMention.remove()); return; }
                    setInput(skillMention.apply(name));
                    return;
                  }
                }
                enterToSend(runSend)(e as unknown as React.KeyboardEvent<HTMLTextAreaElement>);
              }}
              rows={2}
              disabled={chatLoading}
            />
            <SkillSuggest matches={skillMention.matches} onPick={(name) => setInput(name === RESUME_SKILL.name ? skillMention.remove() : skillMention.apply(name))} />
            {resumeOpen && (
              <ResumeSuggest
                tasks={tasks.workTasks.slice(0, 8).map((task) => ({
                  id: task.id,
                  title: task.title,
                  status: task.status,
                  timeText: formatActivityTime(task.updatedAt, tasks.activityNow),
                  active: task.id === activeTaskId,
                }))}
                onPick={(id) => void resumeWorkTask(id)}
              />
            )}
            <div className="chat-input-actions">
              <Tooltip title={modeHint}>
                <Segmented
                  size="small"
                  className="chat-mode-toggle"
                  value={mode}
                  disabled={chatLoading}
                  onChange={(value) => setWorkbenchMode(value as AiChatMode)}
                  options={modeOptions}
                />
              </Tooltip>
              <Tooltip title={chatImages.canAddMore ? '添加图片（也可粘贴或拖入）' : `每条消息最多 ${CHAT_IMAGE_MAX_COUNT} 张图片`}>
                <Button
                  type="text"
                  className="chat-input-attach"
                  icon={<PictureOutlined />}
                  aria-label="添加图片"
                  disabled={chatLoading || !chatImages.canAddMore}
                  onClick={chatImages.openPicker}
                />
              </Tooltip>
              <Tooltip title={chatImages.uploading ? '图片上传中…' : chatLoading ? '停止' : '发送'}>
                <Button type="primary" className="chat-input-send"
                  icon={<GrokBall emotion={chatLoading ? GROK_EMOTION.agentBusy : GROK_EMOTION.standby} size={16} lite />}
                  danger={chatLoading}
                  aria-label={chatLoading ? '停止' : '发送'}
                  disabled={!chatLoading && (chatImages.uploading || (!input.trim() && !chatImages.readyImages.length))}
                  onClick={() => (chatLoading ? stopWorkbenchChat() : runSend())} />
              </Tooltip>
            </div>
          </div>
        </div>
      </Drawer>
    </>
  );
}
