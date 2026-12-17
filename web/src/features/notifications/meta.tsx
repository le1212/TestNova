/** 通知类型注册表：label / 分类 / 图标 / 深链集中在一处，新增通知类型不再散落改 4 个文件。 */
import type { ReactNode } from 'react';
import dayjs from 'dayjs';
import { formatDate } from '../../shared/lib/date';
import {
  AuditOutlined,
  BranchesOutlined,
  BugOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  EyeOutlined,
  FileDoneOutlined,
  FileSearchOutlined,
  HighlightOutlined,
  MessageOutlined,
  NotificationOutlined,
  PictureOutlined,
  ThunderboltOutlined,
  UserOutlined,
  WarningOutlined,
  ApiOutlined,
} from '@ant-design/icons';

export type NotificationCategory = 'all' | 'unread' | 'defect' | 'collab' | 'system';
export type NotificationTypeCategory = Exclude<NotificationCategory, 'all' | 'unread'>;

export interface NotificationItem {
  id: number;
  user_id: number;
  project_id: number | null;
  project_name?: string | null;
  defect_id: number | null;
  defect_no?: string | null;
  defect_title?: string | null;
  case_id: number | null;
  requirement_id: number | null;
  automation_run_id: number | null;
  case_task_id: number | null;
  definition_id: number | null;
  annotation_id: number | null;
  version_id: number | null;
  round_id: number | null;
  review_id: number | null;
  type: string;
  title: string;
  content: string;
  read_at: string | null;
  created_at: string;
}

export interface NotificationCounts {
  all: number;
  unread: number;
  defect: number;
  collab: number;
  system: number;
}

interface TypeMeta {
  label: string;
  category: NotificationTypeCategory;
  chipClass: string;
  icon: ReactNode;
}

const TYPE_META: Record<string, TypeMeta> = {
  overdue: { label: '已逾期', category: 'defect', chipClass: 'is-overdue', icon: <WarningOutlined /> },
  due_soon: { label: '即将到期', category: 'defect', chipClass: 'is-due-soon', icon: <ClockCircleOutlined /> },
  assignment: { label: '缺陷指派', category: 'defect', chipClass: 'is-assign', icon: <UserOutlined /> },
  verification: { label: '缺陷验证', category: 'defect', chipClass: 'is-verify', icon: <AuditOutlined /> },
  watcher: { label: '缺陷关注', category: 'defect', chipClass: 'is-assign', icon: <EyeOutlined /> },
  mention: { label: '评论提及', category: 'defect', chipClass: 'is-comment', icon: <MessageOutlined /> },
  comment: { label: '缺陷动态', category: 'defect', chipClass: 'is-comment', icon: <MessageOutlined /> },
  status_changed: { label: '状态变更', category: 'defect', chipClass: 'is-comment', icon: <BugOutlined /> },
  case_comment: { label: '用例留言', category: 'collab', chipClass: 'is-comment', icon: <MessageOutlined /> },
  annotation: { label: '批注讨论', category: 'collab', chipClass: 'is-comment', icon: <HighlightOutlined /> },
  project_member: { label: '项目成员', category: 'collab', chipClass: 'is-collab', icon: <UserOutlined /> },
  version_member: { label: '版本协作', category: 'collab', chipClass: 'is-collab', icon: <BranchesOutlined /> },
  case_review: { label: '用例评审', category: 'collab', chipClass: 'is-collab', icon: <AuditOutlined /> },
  case_review_conclusion: { label: '评审结论', category: 'collab', chipClass: 'is-collab', icon: <AuditOutlined /> },
  extraction_task: { label: '测试点提取', category: 'system', chipClass: 'is-system', icon: <NotificationOutlined /> },
  case_generation_task: { label: '用例生成', category: 'system', chipClass: 'is-system', icon: <NotificationOutlined /> },
  api_case_generation: { label: '接口用例生成', category: 'system', chipClass: 'is-system', icon: <ApiOutlined /> },
  case_generation_batch: { label: '批量生成', category: 'system', chipClass: 'is-system', icon: <NotificationOutlined /> },
  scenario_e2e_batch: { label: '场景 E2E 生成', category: 'system', chipClass: 'is-system', icon: <NotificationOutlined /> },
  scenario_extraction: { label: '场景提取', category: 'system', chipClass: 'is-system', icon: <NotificationOutlined /> },
  import_structure: { label: '导入结构化', category: 'system', chipClass: 'is-system', icon: <NotificationOutlined /> },
  quality_digest: { label: '质量摘要', category: 'system', chipClass: 'is-system', icon: <FileDoneOutlined /> },
  automation_run: { label: '自动化运行', category: 'system', chipClass: 'is-system', icon: <ThunderboltOutlined /> },
  gitlab_push_synced: { label: '代码推送同步', category: 'system', chipClass: 'is-system', icon: <CodeOutlined /> },
  gitlab_core_batch: { label: '核心回归批次', category: 'system', chipClass: 'is-system', icon: <CodeOutlined /> },
  round_due_soon: { label: '轮次即将到期', category: 'system', chipClass: 'is-due-soon', icon: <ClockCircleOutlined /> },
  round_overdue: { label: '轮次已超期', category: 'system', chipClass: 'is-overdue', icon: <WarningOutlined /> },
  proto_doc_task: { label: '需求草稿生成', category: 'system', chipClass: 'is-system', icon: <FileSearchOutlined /> },
  proto_auto_sync: { label: '原型自动同步', category: 'system', chipClass: 'is-system', icon: <PictureOutlined /> },
};

const FALLBACK_META: TypeMeta = {
  label: '系统通知',
  category: 'system',
  chipClass: 'is-system',
  icon: <NotificationOutlined />,
};

const TYPE_GROUP_ORDER: Array<{ label: string; types: string[] }> = [
  { label: '缺陷提醒', types: ['overdue', 'due_soon', 'assignment', 'verification', 'watcher', 'mention', 'comment', 'status_changed'] },
  { label: '协作消息', types: ['case_comment', 'annotation', 'project_member', 'version_member', 'case_review', 'case_review_conclusion'] },
  { label: '任务结果', types: ['extraction_task', 'case_generation_task', 'case_generation_batch', 'api_case_generation', 'scenario_e2e_batch', 'scenario_extraction', 'import_structure', 'automation_run'] },
  { label: '系统提醒', types: ['quality_digest', 'gitlab_push_synced', 'gitlab_core_batch', 'round_due_soon', 'round_overdue', 'proto_doc_task', 'proto_auto_sync'] },
];

/** 通知偏好弹窗的类型多选分组：与 TYPE_META 共用同一份 label，避免两套文案。 */
export const NOTIFICATION_TYPE_GROUPS = TYPE_GROUP_ORDER.map((group) => ({
  label: group.label,
  options: group.types
    .filter((type) => TYPE_META[type])
    .map((type) => ({ value: type, label: TYPE_META[type].label })),
}));

export function notificationTypeMeta(item: NotificationItem): TypeMeta {
  const meta = TYPE_META[item.type];
  if (meta) return meta;
  if (item.defect_id) return { ...FALLBACK_META, label: '缺陷动态', category: 'defect', chipClass: 'is-comment' };
  if (item.case_id) return { ...FALLBACK_META, label: '用例留言', category: 'collab', chipClass: 'is-comment' };
  return FALLBACK_META;
}

export function notificationTypeLabel(item: NotificationItem): string {
  return notificationTypeMeta(item).label;
}

export function notificationCategoryOf(item: NotificationItem): NotificationTypeCategory {
  return notificationTypeMeta(item).category;
}

export function notificationChip(item: NotificationItem): ReactNode {
  const meta = notificationTypeMeta(item);
  return <span className={`app-notification-chip ${meta.chipClass}`}>{meta.icon}</span>;
}

export interface NotificationLink {
  label: string;
  path: string;
}

/** 深链优先级：生成/任务结果 > 批注/轮次 > 需求/缺陷/用例 > 页面级兜底。 */
export function notificationLinks(item: NotificationItem): NotificationLink[] {
  if (item.type === 'import_structure') return [{ label: '查看导入', path: '/requirements?import_task=1' }];
  if (item.type === 'scenario_e2e_batch' && item.requirement_id) {
    return [{ label: '查看业务场景', path: `/requirements?requirement_id=${item.requirement_id}&scenario_batch=1` }];
  }
  if (item.type === 'scenario_extraction' && item.requirement_id) {
    return [{ label: '查看场景草案', path: `/requirements?requirement_id=${item.requirement_id}&scenario_extract=1` }];
  }
  if (item.type === 'api_case_generation' && item.case_task_id) return [{ label: '查看接口用例', path: `/apitest?definition_id=${item.definition_id || ''}&case_task=${item.case_task_id}` }];
  if (item.case_task_id) {
    if (item.type === 'case_generation_batch') return [{ label: '查看生成结果', path: `/requirements?batch_case_task=${item.case_task_id}` }];
    if (item.requirement_id) return [{ label: '查看生成结果', path: `/requirements?requirement_id=${item.requirement_id}&case_task=${item.case_task_id}` }];
    return [{ label: '查看生成结果', path: `/ai?case_task=${item.case_task_id}` }];
  }
  if (item.automation_run_id) return [{ label: '查看运行', path: `/automation?run_id=${item.automation_run_id}` }];
  if (item.annotation_id && item.requirement_id) {
    return [{ label: '查看批注', path: `/requirements?requirement_id=${item.requirement_id}&raw=1&annotation_id=${item.annotation_id}` }];
  }
  if (item.review_id) return [{ label: '查看评审', path: `/case-reviews/${item.review_id}` }];
  if (item.round_id) return [{ label: '查看执行轮次', path: `/execute/${item.round_id}` }];
  if (item.requirement_id) return [{ label: '查看需求', path: `/requirements?requirement_id=${item.requirement_id}` }];
  if (item.defect_id) return [{ label: '查看缺陷', path: `/defects/${item.defect_id}` }];
  if (item.case_id) return [{ label: '查看用例', path: `/cases/${item.case_id}` }];
  if (item.version_id) return [{ label: '查看版本', path: `/versions/${item.version_id}` }];
  if (item.type === 'project_member') return [{ label: '查看项目', path: '/projects' }];
  if (item.type === 'gitlab_push_synced' || item.type === 'gitlab_core_batch') return [{ label: '查看变更回归', path: '/regression' }];
  if (item.type === 'quality_digest') return [{ label: '查看质量报告', path: '/quality-reports' }];
  if (item.type === 'proto_doc_task' || item.type === 'proto_auto_sync') return [{ label: '查看原型库', path: '/prototypes' }];
  return [];
}

export function notificationTime(value?: string): string {
  if (!value) return '刚刚';
  const date = dayjs(value);
  return date.isSame(dayjs(), 'day') ? date.format('HH:mm') : date.format('MM-DD');
}

/** 日期分组：今天 / 昨天 / 具体日期；key 用于跨分页稳定归并。 */
export function notificationDayKey(value: string): string {
  return formatDate(value);
}

export function notificationDayLabel(value: string): string {
  const date = dayjs(value);
  if (date.isSame(dayjs(), 'day')) return '今天';
  if (date.isSame(dayjs().subtract(1, 'day'), 'day')) return '昨天';
  return date.format('M月D日');
}
