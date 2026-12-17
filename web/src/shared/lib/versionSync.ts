/** 版本用例集变更后进行中轮次的同步结果提示（补入/移出口径与后端 sync 返回一致）。 */
export function syncNote(sync: any): string {
  if (!sync?.rounds || (!sync.added && !sync.removed)) return '';
  const parts = [sync.added ? `补入 ${sync.added} 条` : '', sync.removed ? `移出 ${sync.removed} 条` : ''].filter(Boolean);
  return `；已同步进行中轮次（${parts.join('、')}）`;
}
