/**
 * 路由级错误边界：兜住懒加载 chunk 失败与页面渲染异常，避免整树卸载白屏。
 *
 * - chunk 加载失败（发版后旧 hash 资源 404、弱网超时）：同一会话自动整页重载一次，
 *   重载后拿到新 index.html 引用新资源即恢复；一次会话只自动重载一次，之后给可重试兜底页。
 *   （不能用「距上次重载超过 N 秒就再试」：弱网下一次重载+失败本身就可能超过 N 秒，会无限刷新。）
 * - 其他渲染错误：展示可重试兜底页，不吞异常细节（错误打 console）。
 * - 自动重载放在 componentDidCatch：render 内做跳转副作用在 React 下不可靠，
 *   且一旦跳转被浏览器拦截，render 里 return null 会留下空白页。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Result, Space } from 'antd';

const RELOAD_KEY = 'tcm_route_error_auto_reloaded';

/** sessionStorage 在隐私模式等场景会抛异常：读不到就按「已自动重载过」处理，宁可给兜底页也不死循环。 */
function hasAutoReloaded(): boolean {
  try {
    return sessionStorage.getItem(RELOAD_KEY) === '1';
  } catch {
    return true;
  }
}

function markAutoReloaded(): void {
  try {
    sessionStorage.setItem(RELOAD_KEY, '1');
  } catch {
    // 写不进去则退化为只展示兜底页，由用户手动刷新
  }
}

function isChunkLoadError(error: unknown): boolean {
  const name = (error as { name?: string })?.name ?? '';
  const message = String((error as { message?: string })?.message ?? '');
  return (
    name === 'ChunkLoadError' ||
    name === 'CssLoadError' ||
    /Loading( CSS)? chunk .* failed/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /importing a module script failed/i.test(message)
  );
}

interface RouteErrorBoundaryProps {
  children: ReactNode;
}

interface RouteErrorBoundaryState {
  error: unknown | null;
}

export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): RouteErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[RouteErrorBoundary]', error, info.componentStack);
    // 自动重载一次：新版本部署后旧 hash chunk 已不存在，重载拿到新资源清单是唯一出路
    if (isChunkLoadError(error) && !hasAutoReloaded()) {
      markAutoReloaded();
      window.location.reload();
    }
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleRetry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
        <Result
          status="warning"
          title="页面加载出错"
          subTitle="页面资源加载或渲染失败。刚完成更新时点「刷新页面」通常即可恢复；持续失败请检查网络后重试。"
          extra={
            <Space size={8}>
              <Button type="primary" size="small" onClick={this.handleRetry}>重试</Button>
              <Button size="small" onClick={this.handleReload}>刷新页面</Button>
            </Space>
          }
        />
      </div>
    );
  }
}
