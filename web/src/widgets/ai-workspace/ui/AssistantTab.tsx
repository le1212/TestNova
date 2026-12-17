/** AI 工作台：AI 助手标签页。 */
import { Input, Button, App as AntApp, Alert, Tooltip, Popconfirm, Empty, Segmented } from 'antd';
import { PlusOutlined, DeleteOutlined, HistoryOutlined, PictureOutlined, ForkOutlined, LoadingOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { deleteAiTodo, deleteVectorJob, deleteWorkTask as requestDeleteWorkTask, forkWorkTask as requestForkWorkTask, listVectorJobs, patchAiTodo, retryVectorJob, testMcp as requestTestMcp } from '../../../entities/ai';
import { copyText as copyToClipboard } from '../../../shared/lib/clipboard';

import AiMcpTab from './AiMcpTab';
import AiSkillsTab from './AiSkillsTab';
import type { useAiWorkbench } from '../model/useAiWorkbench';
import { enterToSend, formatActivityTime, formatExactMessageTime } from '../../../features/ai';
import { CHAT_IMAGE_MAX_COUNT } from '../../../features/ai';
import { ChatImageTray } from '../../../features/ai';
import { WorkChatMessage } from '../../../features/ai';
import { setWorkbenchMode, startNewWorkbenchChat, stopWorkbenchChat } from '../../../features/ai';
import type { AiChatMode } from '../../../features/ai';
import { AiArtifactPanel } from '../../../features/ai';

import { SkillSuggest } from '../../../features/ai';
import { ResumeSuggest } from '../../../features/ai';


export default function AssistantTab({ ctx }: { ctx: ReturnType<typeof useAiWorkbench> }) {
  const {
    aiTodos,
    setAiTodos,
    vectorJobs,
    setVectorJobs,
    indexBreaker,
    retryingJobId,
    setRetryingJobId,
    savingArtifact,
    forkingTaskId,
    input,
    setInput,
    blockedOpen,
    setBlockedOpen,
    rounds,
    analysis,
    selectedRound,
    reportDraft,
    setReportDraft,
    resumeOpen,
    setResumeOpen,
    setPetCount,
    setInputFocused,
    handleDecideApproval,
    modeOptions,
    modeHint,
    chatImages,
    scrollRef,
    deleteWorkTask,
    forkWorkTask,
    openWorkTask,
    runWorkTask,
    buildReportDraft,
    saveTestPointArtifact,
    saveReportArtifact,
    skillMention,
    applySkillPick,
    resumeWorkTask,
    emptyBallEmotion,
    points,
    setGenOpen,
    setGenPoints,
    genCases,
    project,
    message,
    workTasks,
    activityNow,
    messages,
    chatLoading,
    activeTaskId,
    mode,
  } = ctx;
  return (
<>
<div className="ai-workbench">
                <aside className="ai-task-list">
                  <div className="ai-pane-title"><span>会话记录</span><HistoryOutlined /></div>
                  <Button block icon={<PlusOutlined />} onClick={() => {
                    if (startNewWorkbenchChat()) { setInput(''); chatImages.clear(); }
                    else message.info('会话进行中，请先停止或等待完成');
                  }}>
                    新建任务
                  </Button>
                  <div className="ai-task-scroll">
                    {!workTasks.length ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚无会话记录" />
                    ) : workTasks.map((task) => (
                      <button key={task.id} type="button" className={`ai-task-item${activeTaskId === task.id ? ' active' : ''}`} onClick={() => void openWorkTask(task)}>
                        <span className="ai-task-title">{task.title}</span>
                        <span className={`ai-task-status ${task.status}`}>{task.status === 'running' ? '进行中' : task.status === 'failed' ? '失败' : task.status === 'stopped' ? '已停止' : '已完成'}</span>
                        <span className="ai-task-time" title={`最近活动：${formatExactMessageTime(task.updatedAt)}`}>{formatActivityTime(task.updatedAt, activityNow)}</span>
                        <span className="ai-task-actions">
                          <Tooltip title="复制为新会话（保留上下文，原会话不变）">
                            <span
                              className="ai-task-fork"
                              role="button"
                              aria-label={`复制会话 ${task.title}`}
                              onClick={(e) => { e.stopPropagation(); void forkWorkTask(task); }}
                            >
                              {forkingTaskId === task.id ? <LoadingOutlined /> : <ForkOutlined />}
                            </span>
                          </Tooltip>
                          <Popconfirm
                            title="删除该会话记录？"
                            description="会话消息与产物将一并删除，不可恢复。"
                            okText="删除"
                            cancelText="取消"
                            okButtonProps={{ danger: true }}
                            onConfirm={() => void deleteWorkTask(task.id)}
                          >
                            <span
                              className="ai-task-del"
                              role="button"
                              aria-label={`删除会话 ${task.title}`}
                              // stopPropagation 只放在气泡阶段：既不冒泡到外层任务卡片，也不影响 Popconfirm 自身的弹出
                              onClick={(e) => e.stopPropagation()}
                            >
                              <DeleteOutlined />
                            </span>
                          </Popconfirm>
                        </span>
                      </button>
                    ))}
                  </div>
                </aside>

                <section className="ai-work-main">
                  <div className="ai-work-context">
                    <div>
                      <h2 className="page-title">AI 工作台</h2>
                    </div>
                  </div>
                  <div ref={scrollRef} className="ai-chat-scroll ai-work-scroll">
                    {!messages.length && (
                      <div className="ai-work-empty">
                        <div
                          style={{ cursor: 'pointer' }}
                          onClick={() => setPetCount((count) => count + 1)}
                        >
                          <GrokBall emotion={emptyBallEmotion} size={144} label="AI 小球" gaze />
                        </div>
                        <span>提问、检索和协同处理测试工作</span>
                      </div>
                    )}
                    {messages.map((m, i) => {
                      const streaming = chatLoading && i === messages.length - 1 && m.role === 'assistant';
                      const pending = streaming && !m.content && !m.toolCalls?.length;
                      return (
                        <WorkChatMessage
                          key={i}
                          role={m.role}
                          content={m.content}
                          images={m.images}
                          timeIso={m.createdAt}
                          timeText={formatActivityTime(m.createdAt, activityNow)}
                          pending={pending}
                          streaming={streaming}
                          toolCalls={m.toolCalls}
                          approvals={m.approvals}
                          onDecideApproval={handleDecideApproval}
                        />
                      );
                    })}
                  </div>
                  <div className="ai-input ai-work-input">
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
                      <Input.TextArea
                        value={input}
                        placeholder="描述需要处理的测试工作，输入 / 可引用技能或恢复历史对话；可粘贴或拖入图片"
                        onChange={(e) => { setInput(e.target.value); skillMention.sync(e.target); }}
                        onSelect={(e) => skillMention.sync(e.target as HTMLTextAreaElement)}
                        onFocus={() => setInputFocused(true)}
                        onBlur={() => { setInputFocused(false); skillMention.close(); setResumeOpen(false); }}
                        onKeyDown={(e) => {
                          if (resumeOpen && e.key === 'Escape') { setResumeOpen(false); return; }
                          if (skillMention.open && skillMention.matches.length) {
                            if (e.key === 'Escape') { skillMention.close(); return; }
                            if (e.key === 'Enter' && !e.shiftKey) {
                              // 联想打开时 Enter 先选首个技能（/resume 则弹出恢复面板），再输入才发送
                              e.preventDefault();
                              setInput(applySkillPick(skillMention.matches[0].name));
                              return;
                            }
                          }
                          enterToSend(() => runWorkTask())(e);
                        }}
                        autoSize={{ minRows: 3, maxRows: 8 }}
                        disabled={chatLoading}
                      />
                      <SkillSuggest matches={skillMention.matches} onPick={(name) => setInput(applySkillPick(name))} />
                      {resumeOpen && (
                        <ResumeSuggest
                          tasks={workTasks.slice(0, 8).map((task) => ({
                            id: task.id,
                            title: task.title,
                            status: task.status,
                            timeText: formatActivityTime(task.updatedAt, activityNow),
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
                            onClick={() => (chatLoading ? stopWorkbenchChat() : runWorkTask())} />
                        </Tooltip>
                      </div>
                    </div>
                  </div>
                </section>

                <AiArtifactPanel
                  aiTodos={aiTodos}
                  onToggleTodo={(todoId, status) => {
                    patchAiTodo(todoId, { status })
                      .then(() => setAiTodos((current) => current.map((todo) => todo.id === todoId ? { ...todo, status } : todo)))
                      .catch(() => {});
                  }}
                  onDeleteTodo={(todoId) => {
                    deleteAiTodo(todoId)
                      .then(() => setAiTodos((current) => current.filter((todo) => todo.id !== todoId)))
                      .catch(() => {});
                  }}
                  indexBreaker={indexBreaker}
                  vectorJobs={vectorJobs}
                  retryingJobId={retryingJobId}
                  onRetryJob={(jobId) => {
                    setRetryingJobId(jobId);
                    retryVectorJob(jobId)
                      .then(() => listVectorJobs(project?.id as number))
                      .then(({ data }) => { setVectorJobs(Array.isArray(data) ? data : []); message.success('索引任务已重新排队'); })
                      .catch(() => {})
                      .finally(() => setRetryingJobId(null));
                  }}
                  onDeleteJob={(jobId) => {
                    deleteVectorJob(jobId)
                      .then(() => { setVectorJobs((current) => current.filter((job) => job.id !== jobId)); message.success('已从列表移除'); })
                      .catch(() => {});
                  }}
                  points={points}
                  genCases={genCases}
                  analysis={analysis}
                  reportDraft={reportDraft}
                  rounds={rounds}
                  selectedRound={selectedRound}
                  savingArtifact={savingArtifact}
                  onSaveTestPointArtifact={() => void saveTestPointArtifact()}
                  onOpenCaseGeneration={() => { setGenPoints(points.map((point) => ({ ...point, point: point.title || point.point }))); setGenOpen(true); }}
                  onOpenCaseImport={() => setGenOpen(true)}
                  onCreateReportDraft={(nextAnalysis, round) => setReportDraft(buildReportDraft(nextAnalysis, round))}
                  onSaveReportArtifact={() => void saveReportArtifact()}
                />
              </div>
</>
  );
}
