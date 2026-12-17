/**
 * AI 悬浮助手的路由白名单（用例详情、用例执行页）。
 * 外壳用它决定要不要加载抽屉 chunk，抽屉内部用它决定渲染，避免两处各写一套正则。
 * 纯函数，无任何业务依赖：外壳只需这一份判定，不应为它拉起整个 agent-dock 切片。
 */
export interface DockRouteContext {
  caseId: number | null;
  roundId: number | null;
}

export function dockRouteContext(pathname: string): DockRouteContext {
  const caseMatch = pathname.match(/^\/cases\/(\d+)$/);
  const roundMatch = pathname.match(/^\/execute\/(\d+)$/);
  return {
    caseId: caseMatch ? Number(caseMatch[1]) : null,
    roundId: roundMatch ? Number(roundMatch[1]) : null,
  };
}

/** 是否属于悬浮助手的可用页面。 */
export function isDockRoute(pathname: string): boolean {
  const { caseId, roundId } = dockRouteContext(pathname);
  return caseId !== null || roundId !== null;
}
