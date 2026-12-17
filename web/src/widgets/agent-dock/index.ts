export { default } from './ui/AgentDock';
export { default as AgentDock } from './ui/AgentDock';
// 白名单判定下沉到 shared/lib/dockRoute：外壳直接从那里拿，避免为纯函数拉起本切片。
// 这里保留再导出，维持切片公共 API 不变（仅转发，不含组件静态引用链以外的内容）。
export { isDockRoute, dockRouteContext } from '../../shared/lib/dockRoute';
export type { DockRouteContext } from '../../shared/lib/dockRoute';
