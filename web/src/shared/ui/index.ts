/**
 * 通用 UI 组件 public API（shared/ui）。
 * 约定：组件一律具名导出；消费方统一 `import { X } from '<...>/shared/ui'`，
 * 禁止深层导入具体文件、禁止默认导入（由 check-frontend-architecture 阻断）。
 */
export { PageFrame, Metric, MetricStrip, WorkspaceSection } from './page-frame';
export { ResizableTable } from './resizable-table';
export { GrokBall, GROK_EMOTION } from './grok-ball';
export { AutoFitTitle } from './auto-fit-title';
export {
  DangerConfirm,
  openDangerConfirm,
  type DangerConfirmOptions,
  type DangerConfirmProps,
} from './danger-confirm';
export { ScriptEditor, highlightSource } from './script-editor';
export { ScrollTopFab } from './scroll-top-fab';
export { UserAvatar } from './user-avatar';
export { VirtualList, type VirtualListHandle } from './virtual-list';
export { TrendAreaChart, TrendLegend, type TrendPointLike, type TrendSeriesMeta } from './trend-area-chart';
export { RouteErrorBoundary } from './route-error-boundary';
