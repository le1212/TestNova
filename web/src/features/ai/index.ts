/** AI 交互切片 public API：工作台模型/hook、聊天 UI、决策检查与图片工具。 */
export { default as AiCaseParseDrawer } from './ui/ai-case-parse-drawer';
export { default as ChatImageTray, ChatImageGallery } from './ui/chat-image-tray';
export { default as SkillSuggest, useSkillMention } from './ui/skill-suggest';
export { default as ResumeSuggest, RESUME_SKILL, withResumeSkill } from './ui/resume-suggest';
export { default as WorkChatMessage } from './ui/WorkChatMessage';
export { default as AiArtifactPanel } from './ui/AiArtifactPanel';
export { default as FailureTriage } from './ui/FailureTriage';
export { default as DecisionFindings } from './ui/DecisionFindings';

export { assistantBallEmotion } from './model/emotion';
export { useDecisionCheck } from './model/decisionCheck';
export {
  EXECUTION_CASE_UPDATED_EVENT,
  agentModeHint,
  agentModeOptions,
  enterToSend,
  formatActivityTime,
  formatExactMessageTime,
  serializeMsgs,
} from './model/chatUtils';
export type {
  AiChatMode,
  ChatMsg,
  ExecutionCaseUpdatePayload,
  OpenPageTarget,
  ToolApproval,
  ToolCallInfo,
  WorkMode,
  WorkTask,
} from './model/chatUtils';
export {
  attachWorkbenchTask,
  decideWorkbenchApproval,
  getWorkbenchChatSnapshot,
  isWorkbenchTaskDeleted,
  mapWorkChatMessages,
  markWorkbenchTaskDeleted,
  registerWorkbenchChatHost,
  resetWorkbenchSession,
  sendWorkbenchMessage,
  setWorkbenchMode,
  startNewWorkbenchChat,
  stopWorkbenchChat,
  subscribeWorkbenchChat,
} from './model/workbenchChat';
export { mapWorkTask, useWorkTasks } from './model/useWorkTasks';
export { useChatImages } from './model/useChatImages';
export { getActiveParseSessionTaskId } from './model/parseAssistantSession';
export {
  CHAT_IMAGE_ACCEPT,
  CHAT_IMAGE_MAX_COUNT,
  CHAT_IMAGE_MAX_MB,
  aiAttachmentUrl,
  isImageDrag,
  pickImageFiles,
  preloadChatImage,
} from './lib/chatImages';
export type { ChatImageRef } from './lib/chatImages';
