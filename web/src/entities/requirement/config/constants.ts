/** 需求点优先级/状态的展示映射：表格、抽屉、筛选条共用一份。 */
import type { RequirementPriority } from '../model/types';
import { PRIORITY_COLOR, PRIORITY_ORDER } from '../../../shared/config/priority';

export { PRIORITY_COLOR };

export const PRIORITY_OPTIONS: RequirementPriority[] = [...PRIORITY_ORDER];

export const STATUS_MAP: Record<string, { label: string; color: string }> = {
  open: { label: '待确认', color: 'default' },
  clarifying: { label: '澄清中', color: 'orange' },
  confirmed: { label: '已确认', color: 'green' },
};
