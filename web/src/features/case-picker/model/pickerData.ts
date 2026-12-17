/** 用例挑选数据模型：筛选、模块计数与勾选收敛，保持原 useMemo 的拆分粒度。 */
import { PRIORITY_ORDER } from '../../../shared/config/priority';

export type PickerSelectionMode = 'all' | 'explicit';

const PRIORITY_RANK = new Map(PRIORITY_ORDER.map((value, index) => [value, index]));

export const PRIORITY_OPTIONS = PRIORITY_ORDER.map((value) => ({ value, label: value }));

function parseTags(value: any): string[] {
  try {
    const arr = JSON.parse(value || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

type FilterArgs = {
  rows: any[];
  keyword: string;
  moduleKey: number | null;
  statuses: string[];
  priorities: string[];
  types: string[];
  tags: string[];
  endpointIds: number[];
  sort: string;
  showTarget: boolean;
  allowRelink: boolean;
  relink: boolean;
  targetIds: number[];
  moduleList: any[];
};

export function buildPickerFilterData({
  rows,
  keyword,
  moduleKey,
  statuses,
  priorities,
  types,
  tags,
  endpointIds,
  sort,
  showTarget,
  allowRelink,
  relink,
  targetIds,
  moduleList,
}: FilterArgs) {
  const targetSet = new Set(targetIds);

  // 模块过滤与服务端口径一致：选中节点连同全部子孙模块
  const scopedModuleIds = (() => {
    if (!moduleKey) return null;
    const ids = new Set<number>([moduleKey]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const item of moduleList) {
        if (item.parent_id && ids.has(item.parent_id) && !ids.has(item.id)) { ids.add(item.id); grew = true; }
      }
    }
    return ids;
  })();

  const kw = keyword.trim().toLowerCase();
  const endpointSet = new Set(endpointIds);
  // baseRows = 除模块外的全部筛选结果，模块树计数以此为准（切换节点时其余模块计数保持可见）
  // 端筛选口径与后端一致：用例的适用端命中任一选中端（不分端的用例不命中）
  const baseRows = rows.filter((row) => {
    const rowTags = parseTags(row.tags);
    return (!kw || `${row.external_id || ''} ${row.title || ''}`.toLowerCase().includes(kw))
      && (!statuses.length || statuses.includes(row.status))
      && (!priorities.length || priorities.includes(row.priority))
      && (!types.length || types.includes(row.type))
      && (!tags.length || tags.some((t) => rowTags.some((tag) => tag.toLowerCase().includes(t.toLowerCase()))))
      && (!endpointSet.size || (row.endpoints || []).some((e: any) => endpointSet.has(e.id)));
  });

  const list = scopedModuleIds ? baseRows.filter((row) => scopedModuleIds.has(row.module_id)) : baseRows;
  const filteredRows = [...list].sort((a, b) => {
    if (sort === 'priority') return (PRIORITY_RANK.get(a.priority) ?? 9) - (PRIORITY_RANK.get(b.priority) ?? 9) || b.id - a.id;
    if (sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
    return b.id - a.id;
  });

  /** 已关联其他需求点（需求点场景才识别）：改挂关闭时不可选 */
  const linkedElsewhere = (row: any) => Boolean(allowRelink && row.requirement_point_id != null && !targetSet.has(row.id));
  const isSelectable = (row: any) => !targetSet.has(row.id) && (!linkedElsewhere(row) || relink);
  const isHidden = (row: any) => targetSet.has(row.id) || linkedElsewhere(row);

  const addableRows = filteredRows.filter(isSelectable);
  const visibleRows = showTarget ? filteredRows : filteredRows.filter((row) => !isHidden(row));
  const matchedAddableIds = addableRows.map((row) => row.id);

  const moduleById = new Map(moduleList.map((item) => [item.id, item]));
  // 直接计数后逐级上滚，得到每个模块（含子孙）的可选数
  const direct = new Map<number, number>();
  for (const row of baseRows) {
    if (!isSelectable(row) || !row.module_id) continue;
    direct.set(row.module_id, (direct.get(row.module_id) || 0) + 1);
  }
  const countByModule = new Map(direct);
  for (const item of moduleList) {
    let cur: any = item;
    const visited = new Set<number>();
    while (cur?.parent_id && !visited.has(cur.id)) {
      visited.add(cur.id);
      countByModule.set(cur.parent_id, (countByModule.get(cur.parent_id) || 0) + (direct.get(cur.id) || 0));
      cur = moduleById.get(cur.parent_id);
    }
  }

  const baseAddableCount = baseRows.filter(isSelectable).length;
  const baseBlockedCount = baseRows.length - baseAddableCount;

  const tagOptions = (() => {
    const all = new Set<string>();
    for (const row of rows) for (const tag of parseTags(row.tags)) all.add(tag);
    return [...all].sort((a, b) => a.localeCompare(b, 'zh-CN')).map((v) => ({ value: v, label: v }));
  })();

  const rowById = new Map(rows.map((row) => [row.id, row]));

  return {
    targetSet,
    linkedElsewhere,
    isSelectable,
    addableRows,
    visibleRows,
    matchedAddableIds,
    countByModule,
    baseAddableCount,
    baseBlockedCount,
    tagOptions,
    rowById,
  };
}

type SelectionArgs = {
  mode: PickerSelectionMode;
  explicit: number[];
  matchedAddableIds: number[];
  rowById: Map<number, any>;
  isSelectable: (row: any) => boolean;
  linkedElsewhere: (row: any) => boolean;
};

export function buildPickerSelectionData({
  mode,
  explicit,
  matchedAddableIds,
  rowById,
  isSelectable,
  linkedElsewhere,
}: SelectionArgs) {
  // 勾选集合按当前可选择性收敛：关闭「允许改挂」或筛选变化后，不可选的行不得被提交
  const raw = mode === 'all' ? matchedAddableIds : explicit;
  const selectedIds = raw.filter((id) => {
    const row = rowById.get(id);
    return !row || isSelectable(row);
  });
  const selectedRows = selectedIds.map((id) => rowById.get(id)).filter(Boolean);
  const relinkCount = selectedRows.filter(linkedElsewhere).length;
  const stats = new Map<string, number>();
  for (const row of selectedRows) {
    if (row?.priority) stats.set(row.priority, (stats.get(row.priority) || 0) + 1);
  }
  const priorityStats = PRIORITY_ORDER.filter((value) => stats.get(value)).map((value) => `${value} ${stats.get(value)}`);
  const current = new Set(matchedAddableIds);
  const outsideCount = mode !== 'explicit' ? 0 : selectedIds.filter((id) => !current.has(id)).length;

  return { selectedIds, relinkCount, priorityStats, outsideCount };
}
