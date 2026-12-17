/** 工作台会话引擎对组件暴露的快照与宿主契约（从 workbenchChat 抽出，避免模型文件超限）。 */
import type { AiChatMode, ChatMsg, OpenPageTarget, WorkTask } from './chatUtils';

export interface WorkbenchChatSnapshot {
  messages: ChatMsg[];
  chatLoading: boolean;
  activeTaskId: number | null;
  /** 会话所属项目，切项目时据此重置 */
  sessionProjectId?: number;
  /** 当前对话模式（两个入口共用，切换页面不丢失） */
  mode: AiChatMode;
}

export interface WorkbenchChatHost {
  getProjectId: () => number | undefined;
  /** 产物摘要，会话完成写入工作记忆时使用（组件卸载后拿不到则省略） */
  getArtifactSummary?: () => string;
  /** open_page 弹窗被浏览器拦截（组件卸载期间不会发生提示） */
  onOpenBlocked?: (_target: OpenPageTarget) => void;
  /** 新建任务成功：左侧列表插入记录，组件侧清理上一任务的产物 */
  onTaskCreated?: (_task: WorkTask) => void;
  /** 任务状态/最近活动变化（左侧列表刷新） */
  onTaskUpdated: (_taskId: number, _patch: { status?: WorkTask['status']; updatedAt?: string }) => void;
}
