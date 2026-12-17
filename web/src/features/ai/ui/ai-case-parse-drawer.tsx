/** AI 助手侧边对话：按页面上下文解析回填或自由问答；会话按页面上下文分段保活（parseAssistantSession），历史归档到 AI 工作台。 */
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { App as AntApp, Button, Drawer, Input, Tooltip, Alert, Space } from 'antd';
import { ArrowUpOutlined, CheckOutlined, PictureOutlined, PlusOutlined, StopOutlined } from '@ant-design/icons';
import { fetchSkills, fetchWorkTasks, fetchWorkTaskMessages } from '../api/parseSessionClient';
import { enterToSend, formatActivityTime } from '../model/chatUtils';
import { toolLabel } from '../config/toolLabels';
import type { ChatImageRef } from '../lib/chatImages';
import type { PastedCaseFields } from '../../../entities/case';
import type { PastedDefectFields } from '../../../entities/defect';
import { CHAT_IMAGE_MAX_COUNT } from '../lib/chatImages';
import { useChatImages } from '../model/useChatImages';
import {
  adoptParseTask,
  clearParseBlockedOpen,
  EMPTY_PARSE_SNAPSHOT,
  ensureParseSession,
  getParseSessionSnapshot,
  sendParseMessage,
  startNewParseSegment,
  stopParseTurn,
  subscribeParseSession,
} from '../model/parseAssistantSession';
import ChatImageTray, { ChatImageGallery } from './chat-image-tray';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { assistantBallEmotion } from '../model/emotion';
import SkillSuggest, { useSkillMention } from './skill-suggest';
import ResumeSuggest, { RESUME_SKILL, withResumeSkill } from './resume-suggest';
import { getWorkbenchChatSnapshot } from '../model/workbenchChat';

const markdownComponents = { table: ({ children }: any) => <div className="ai-parse-table-wrap"><table>{children}</table></div> };

/** 单条气泡：memo 化，流式更新只重渲染最后一条，历史消息不再重复解析 markdown。 */
const ParseBubble = memo(function ParseBubble({ role, content, images, streaming, emotion }: { role: string; content: string; images?: ChatImageRef[]; streaming: boolean; emotion: any }) {
  const isUser = role === 'user';
  return (
    <div className={`ai-parse-msg${isUser ? ' ai-parse-msg-user' : ''}`}>
      {!isUser && <GrokBall emotion={emotion} size={22} lite />}
      <div className="ai-parse-bubble">
        <ChatImageGallery images={images} />
        {!isUser
          ? content
            ? <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{content}</ReactMarkdown>
            : (streaming ? '正在处理…' : null)
          : content}
      </div>
    </div>
  );
});

interface Props {
  open: boolean;
  projectId: number;
  onClose: () => void;
  /** 解析领域：case 用例表单（默认）/ defect 缺陷表单，决定 schema 契约与 JSON 提取。 */
  parseDomain?: 'case' | 'defect';
  /** 编辑页传入：识别出字段后回填表单；其他页面可不传。 */
  onApply?: (fields: PastedCaseFields | PastedDefectFields) => void;
  /** 打开抽屉时预填的待识别文本（粘贴识别弹窗联动）。 */
  initialText?: string;
  /** 每次发送时快照当前页面（页面类型 + 表单值），服务端注入系统提示让 Agent 感知页面内容。 */
  getPageContext?: () => Record<string, unknown>;
}

export default function AiCaseParseDrawer({ open, projectId, onClose, onApply, getPageContext, initialText, parseDomain = 'case' }: Props) {
  const { message } = AntApp.useApp();
  // 会话状态在模块级单例（parseAssistantSession）：关闭抽屉、路由切换都不清空，流式回合后台继续
  const chat = useSyncExternalStore(subscribeParseSession, getParseSessionSnapshot);
  const [input, setInput] = useState('');
  const [skills, setSkills] = useState<any[]>([]);
  // /resume 恢复面板：当前项目本人名下的历史会话（GET /ai/work-tasks 已按项目+所有者过滤）
  const [resumeTasks, setResumeTasks] = useState<any[]>([]);
  const [resumeOpen, setResumeOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  // 图片附件：粘贴 / 拖拽 / 点击上传，随下一条消息发送
  const chatImages = useChatImages({
    projectId,
    disabled: chat.streaming,
    onError: (text) => message.error(text),
  });

  /* ---------- 会话身份：解析领域:页面:实体ID:项目ID；getPageContext 多为内联箭头（引用不稳定），经 ref 取最新快照 ---------- */
  const pageCtxRef = useRef(getPageContext);
  pageCtxRef.current = getPageContext;
  const sessionKey = useMemo(() => {
    if (!open || !projectId) return null;
    const ctx = (pageCtxRef.current?.() || {}) as Record<string, unknown>;
    const page = String(ctx.page || 'page');
    const entity = Number(ctx.case_id) || Number(ctx.version_id) || '';
    return `${parseDomain}:${page}:${entity}:${projectId}`;
  }, [open, projectId, parseDomain]);

  useEffect(() => {
    // 同 key 延续；跨页面/实体/项目自动收尾旧段并开新会话（模块内处理）
    if (sessionKey) ensureParseSession(sessionKey);
  }, [sessionKey]);

  useEffect(() => {
    if (open && initialText) setInput(initialText);
  }, [open, initialText]);

  // 抽屉打开时加载可引用的项目/全局技能，并准备 /resume 的历史会话列表
  useEffect(() => {
    if (!open) return;
    fetchSkills(projectId)
      .then((data) => setSkills(data))
      .catch(() => setSkills([]));
    fetchWorkTasks(projectId)
      .then((data) => setResumeTasks(data || []))
      .catch(() => setResumeTasks([]));
  }, [open, projectId]);

  // key 未就绪（页面数据未加载）时展示空视图，避免透出上一个页面的遗留会话
  const view = sessionKey ? chat : EMPTY_PARSE_SNAPSHOT;
  const { bubbles, streaming, toolNotes, parsed, blockedOpen } = view;

  const skillMention = useSkillMention(input, withResumeSkill(skills));
  const applySkillPick = (name: string) => {
    if (name === RESUME_SKILL.name) {
      setResumeOpen(true);
      // /resume 不作为引用令牌留在消息里，摘除后打开恢复面板
      return skillMention.remove();
    }
    return skillMention.apply(name);
  };

  const send = () => {
    if (!projectId || !sessionKey) return;
    const text = input;
    const images = chatImages.readyImages;
    if ((!text.trim() && !images.length) || streaming || chatImages.uploading) return;
    setInput('');
    setResumeOpen(false);
    chatImages.clear();
    void sendParseMessage({
      projectId,
      text,
      images,
      pageContext: pageCtxRef.current?.(),
      domain: parseDomain,
    });
  };

  /** /resume 恢复历史会话：引擎接管该任务的归档 ID，后续消息继续写入同一任务 */
  const resumeTask = async (id: number) => {
    setResumeOpen(false);
    if (streaming) {
      message.info('当前会话正在进行，请等待完成或点击停止后再切换');
      return;
    }
    try {
      const data = await fetchWorkTaskMessages(id);
      const adopted = adoptParseTask(id, (data.messages || []).map((item: any) => ({
        role: item.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: item.content,
        images: Array.isArray(item.images) && item.images.length ? item.images : undefined,
      })));
      if (!adopted) return;
      setInput('');
      message.success('已恢复历史对话');
    } catch {
      message.error('恢复对话失败，请重试');
    }
  };

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [bubbles, toolNotes]);

  return (
    <Drawer
      className="ai-parse-drawer"
      // 头部不显示标题文案；antd 在没有 title 时连整个头部（含「关闭」按钮）都不渲染，故保留仅屏幕阅读器可见的名称
      title={<span className="sr-only">AI 助手</span>}
      placement="right"
      width={430}
      open={open}
      onClose={onClose}
      closeIcon={null}
      extra={
        <Space size={4}>
          <Tooltip title={streaming ? '会话进行中，请先停止' : '开启一段新对话，当前对话归档到 AI 工作台'}>
            <Button
              type="text"
              size="small"
              icon={<PlusOutlined />}
              disabled={streaming}
              onClick={() => {
                if (!startNewParseSegment()) message.info('会话进行中，请先停止或等待完成');
              }}
            >
              新对话
            </Button>
          </Tooltip>
          <Button type="text" size="small" onClick={onClose}>关闭</Button>
        </Space>
      }
      styles={{ body: { display: 'flex', flexDirection: 'column', padding: '12px 16px' } }}
    >
      <div ref={listRef} className="ai-parse-msgs">
        {bubbles.length === 0 && (
          <div className="ai-parse-empty">
            <GrokBall emotion={GROK_EMOTION.happy} size={96} label="开心的 AI 小球" gaze />
            <span>
              {parseDomain === 'defect'
                ? <>粘贴缺陷文本或直接提问；<br />AI 可检索项目数据、协助缺陷分析与质量检查。<br />关闭抽屉不会结束对话，重新打开可继续。</>
                : <>粘贴用例文本或直接提问；<br />AI 可检索项目数据、协助测试设计与分析。<br />关闭抽屉不会结束对话，重新打开可继续。</>}
            </span>
          </div>
        )}
        {bubbles.map((bubble, index) => {
          const streamingBubble = streaming && bubble.role === 'assistant' && index === bubbles.length - 1;
          return (
            <ParseBubble
              key={index}
              role={bubble.role}
              content={bubble.content}
              images={bubble.images}
              streaming={streamingBubble}
              emotion={assistantBallEmotion(streamingBubble && !bubble.content, bubble.content)}
            />
          );
        })}
        {toolNotes.map((note) => <div key={note.name} className="ai-parse-tools">正在调用工具：{toolLabel(note.name)}{note.count > 1 ? ` ×${note.count}` : ''}…</div>)}
      </div>
      {parsed && onApply && (
        <div className="ai-parse-apply">
          <span>已识别出 {Object.keys(parsed).length} 个字段</span>
          <Button type="primary" size="small" icon={<CheckOutlined />} onClick={() => onApply(parsed)}>应用到表单</Button>
        </div>
      )}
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
                clearParseBlockedOpen();
              }}
            >
              打开页面
            </Button>
          }
          onClose={clearParseBlockedOpen}
        />
      )}
      <div
        className="ai-parse-input chat-input-shell"
        onPaste={chatImages.handlePaste}
        onDragEnter={chatImages.handleDragEnter}
        onDragOver={chatImages.handleDragOver}
        onDragLeave={chatImages.handleDragLeave}
        onDrop={chatImages.handleDrop}
      >
        <ChatImageTray
          images={chatImages.images}
          dragActive={chatImages.dragActive}
          disabled={streaming}
          max={CHAT_IMAGE_MAX_COUNT}
          onRemove={chatImages.remove}
          onPick={chatImages.openPicker}
        />
        <Input.TextArea
          value={input}
          placeholder={parseDomain === 'defect' ? '粘贴缺陷文本、图片，或输入 / 引用技能、恢复历史对话' : '粘贴用例文本、图片，或输入 / 引用技能、恢复历史对话'}
          onChange={(event) => { setInput(event.target.value); skillMention.sync(event.target); }}
          onSelect={(event) => skillMention.sync(event.target as HTMLTextAreaElement)}
          onBlur={() => { skillMention.close(); setResumeOpen(false); }}
          onKeyDown={(event) => {
            if (resumeOpen && event.key === 'Escape') { setResumeOpen(false); return; }
            if (skillMention.open && skillMention.matches.length) {
              if (event.key === 'Escape') { skillMention.close(); return; }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                setInput(applySkillPick(skillMention.matches[0].name));
                return;
              }
            }
            enterToSend(send)(event);
          }}
          autoSize={{ minRows: 3, maxRows: 6 }}
          disabled={streaming}
        />
        <SkillSuggest matches={skillMention.matches} onPick={(name) => setInput(applySkillPick(name))} />
        {resumeOpen && (
          <ResumeSuggest
            tasks={resumeTasks
              // 工作台/悬浮助手单例正持有的会话不进抽屉恢复列表：两侧同时写同一任务会互相覆盖
              .filter((task: any) => task.id !== getWorkbenchChatSnapshot().activeTaskId)
              .slice(0, 8)
              .map((task: any) => ({
                id: task.id,
                title: task.title,
                status: task.status,
                timeText: formatActivityTime(task.updated_at),
              }))}
            onPick={(id) => void resumeTask(id)}
          />
        )}
        <div className="chat-input-actions">
          <Tooltip title={chatImages.canAddMore ? '添加图片（也可粘贴或拖入）' : `每条消息最多 ${CHAT_IMAGE_MAX_COUNT} 张图片`}>
            <Button
              type="text"
              className="chat-input-attach"
              icon={<PictureOutlined />}
              aria-label="添加图片"
              disabled={streaming || !chatImages.canAddMore}
              onClick={chatImages.openPicker}
            />
          </Tooltip>
          <span className="muted">Enter 发送，Shift+Enter 换行</span>
          {streaming ? (
            <Tooltip title="停止">
              <Button danger className="chat-input-send" icon={<StopOutlined />} aria-label="停止" onClick={stopParseTurn} />
            </Tooltip>
          ) : (
            <Tooltip title={chatImages.uploading ? '图片上传中…' : '发送'}>
              <Button type="primary" className="chat-input-send" icon={<ArrowUpOutlined />} aria-label="发送"
                disabled={chatImages.uploading || (!input.trim() && !chatImages.readyImages.length)} onClick={send} />
            </Tooltip>
          )}
        </div>
      </div>
    </Drawer>
  );
}
