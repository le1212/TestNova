/** 业务场景类型与列表估算常量（工作台/列表共用）。 */
import type { ScenarioKind } from '../../../entities/requirement';

export const KIND_META: Record<ScenarioKind, { label: string; color: string }> = {
  main: { label: '主流程', color: 'blue' },
  alternative: { label: '备选流', color: 'gold' },
  exception: { label: '异常流', color: 'red' },
};
export const KIND_OPTIONS = (Object.keys(KIND_META) as ScenarioKind[]).map((value) => ({ value, label: KIND_META[value].label }));
/** 批量估算：并发 3 个场景、单场景约 12 秒，约 15 个/分钟。 */
export const BATCH_SCENARIOS_PER_MINUTE = 15;
/** 场景卡片实测约 84px（名称 + 一行标签 + 步骤计数）；仅用于未测量卡片的占位估算。 */
export const SCENARIO_ITEM_ESTIMATE = 84;
