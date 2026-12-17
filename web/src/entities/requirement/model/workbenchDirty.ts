/** 测试点工作台未保存编辑的全局标记：通知深链切换文档/项目前先拦截，避免静默丢弃编辑。 */
let unsaved = false;

export function setWorkbenchUnsaved(value: boolean): void {
  unsaved = value;
}

export function hasUnsavedWorkbench(): boolean {
  return unsaved;
}
