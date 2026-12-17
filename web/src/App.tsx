/** 路由树，以及认证恢复和 HTTP 错误提示桥接。页面按路由懒加载分包，首屏只下载框架与当前页。 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { App as AntApp, Button, Space, Spin } from 'antd';
import { http, setHttpErrorHandler } from './api';
import { useStore } from './store';
import { RouteErrorBoundary } from './shared/ui';
import { AppLayout } from './widgets/app-shell';

// 登录页也走分包：已登录用户的首屏不再下载登录表单代码。
const Login = lazy(() => import('./pages/Login'));

// 业务页面全部分包按需加载。
const Projects = lazy(() => import('./pages/Projects'));
const Performance = lazy(() => import('./pages/Performance'));
const Organizations = lazy(() => import('./pages/Organizations'));
const CaseReview = lazy(() => import('./pages/case-reviews/[id]'));
const MyWorkspace = lazy(() => import('./pages/MyWorkspace'));
const Cases = lazy(() => import('./pages/cases'));
const CaseDetail = lazy(() => import('./pages/cases/detail'));
const CaseEditorPage = lazy(() => import('./pages/cases/editor'));
const Versions = lazy(() => import('./pages/Versions'));
const VersionDetail = lazy(() => import('./pages/VersionDetail'));
const Execute = lazy(() => import('./pages/execute/[roundId]'));
const Stats = lazy(() => import('./pages/Stats'));
const QualityReports = lazy(() => import('./pages/QualityReports'));
const Records = lazy(() => import('./pages/Records'));
const Requirements = lazy(() => import('./pages/requirements'));
const Prototypes = lazy(() => import('./pages/Prototypes'));
const ApiTest = lazy(() => import('./pages/api-test'));
const AiPanel = lazy(() => import('./pages/ai'));
const Settings = lazy(() => import('./pages/settings'));
const Reports = lazy(() => import('./pages/Reports'));
const Defects = lazy(() => import('./pages/defects'));
const DefectAnalytics = lazy(() => import('./pages/defects/analytics'));
const DefectDetailPage = lazy(() => import('./pages/defects/detail'));
const DefectCreatePage = lazy(() => import('./pages/defects/create'));
const ShareDefect = lazy(() => import('./pages/ShareDefect'));
const McpAuthorize = lazy(() => import('./pages/McpAuthorize'));
const Collaboration = lazy(() => import('./pages/Collaboration'));
const Automation = lazy(() => import('./pages/automation'));
const Regression = lazy(() => import('./pages/Regression'));

function RouteFallback() {
  return <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}><Spin /></div>;
}

type SessionUser = {
  id: number;
  username: string;
  display_name: string;
  role: string;
  session_version?: number;
  is_system_admin?: boolean;
  status?: string;
};

/** 快照只用于首屏骨架；任何完整性校验失败都必须重新向服务端确认会话。 */
function readSessionSnapshot(): SessionUser | null {
  const token = localStorage.getItem('tcm_token');
  if (!token) return null;
  try {
    const candidate = JSON.parse(localStorage.getItem('tcm_user') || 'null') as SessionUser | null;
    if (!candidate || !Number.isInteger(candidate.id) || candidate.id <= 0
      || typeof candidate.username !== 'string' || typeof candidate.role !== 'string'
      || candidate.status === 'disabled') return null;
    return candidate;
  } catch {
    return null;
  }
}

/** 清掉本地会话并把内存里的用户置空（401、账号禁用与手动重新登录共用）。 */
function clearSession(setUser: (user: null) => void) {
  localStorage.removeItem('tcm_token');
  localStorage.removeItem('tcm_user');
  setUser(null);
}

/** 页面隐藏时暂停后台校验，回到可见页立即重验，避免后台标签页长期占用会话。 */
function whenActive(signal: AbortSignal): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const onVisible = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', onVisible);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      document.removeEventListener('visibilitychange', onVisible);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    document.addEventListener('visibilitychange', onVisible);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function RequireAuth({ children }: { children: JSX.Element }) {
  // 合法快照先渲染受保护页，/auth/me 仅在后台复核；最终权限仍由每个服务端请求裁决。
  const { user, setUser } = useStore();
  const [initialSession] = useState(() => {
    const snapshot = readSessionSnapshot();
    const restoring = !snapshot && Boolean(localStorage.getItem('tcm_token'));
    return { snapshot, state: (restoring ? 'restoring' : 'ready') as 'restoring' | 'ready' };
  });
  const [authState, setAuthState] = useState<'restoring' | 'ready' | 'failed'>(initialSession.state);
  const [attempt, setAttempt] = useState(0);
  const snapshot = initialSession.snapshot;
  // 只做首帧初始化：revalidate 会把上一次服务端确认的会话写回 ref，渲染期覆盖会让
  // session_version 轮换校验永远对比启动快照，轮换只有在 401 时才会被发现。
  const snapshotRef = useRef<SessionUser | null>(snapshot);

  useEffect(() => {
    const token = localStorage.getItem('tcm_token');
    if (!token) {
      setAuthState('ready');
      return;
    }
    // 快照优先，其次使用登录流程刚写入 store 的用户；两者都没有才进入恢复态。
    const baseline = snapshot ?? (user as SessionUser | null);
    if (baseline && !user) setUser(baseline);
    setAuthState(baseline ? 'ready' : 'restoring');
    let alive = true;
    let retryTimer = 0;
    let failures = 0;
    const controller = new AbortController();

    const rejectSession = () => {
      if (!alive) return;
      alive = false;
      controller.abort();
      clearSession(setUser);
      setAuthState('ready');
    };

    const scheduleRetry = () => {
      if (!alive) return;
      failures += 1;
      if (!baseline && failures >= 3) {
        setAuthState('failed');
        return;
      }
      // 快照用户先正常使用；后台复核失败按指数退避，不阻塞页面，也不高频轰炸服务端。
      // 无快照（恢复态）时向用户承诺有界的失败反馈：首次 5s、其后 10s，约 20s 内落到可重试页，
      // 而不是让「恢复中」无限转圈（快照在时页面已可正常使用，放宽到 30s 起步）。
      const delay = baseline
        ? Math.min(30_000 * 2 ** Math.min(failures - 1, 3), 120_000)
        : Math.min(5_000 * 2 ** (failures - 1), 10_000);
      retryTimer = window.setTimeout(() => void revalidate(), delay);
    };

    const revalidate = async () => {
      if (!alive || controller.signal.aborted) return;
      window.clearTimeout(retryTimer);
      await whenActive(controller.signal);
      if (!alive || controller.signal.aborted) return;
      try {
        const { data } = await http.get('/auth/me', { timeout: 8000, signal: controller.signal, suppressErrorToast: true });
        if (!alive) return;
        const confirmed = data?.user as SessionUser | undefined;
        if (!confirmed || confirmed.status === 'disabled' || (baseline && confirmed.id !== baseline.id)) {
          rejectSession();
          return;
        }
        const previous = snapshotRef.current;
        if (previous?.session_version !== undefined && confirmed.session_version !== undefined
          && Number(previous.session_version) !== Number(confirmed.session_version)) {
          rejectSession();
          return;
        }
        snapshotRef.current = confirmed;
        setUser(confirmed);
        setAuthState('ready');
        failures = 0;
        retryTimer = window.setTimeout(() => void revalidate(), 5 * 60_000);
      } catch (error: any) {
        if (!alive || controller.signal.aborted) return;
        // 401（含账号禁用/session_version 失效）是明确答案，立即清会话；其余失败保留快照并重试。
        if (error?.response?.status === 401) rejectSession();
        else scheduleRetry();
      }
    };

    void revalidate();
    return () => {
      alive = false;
      controller.abort();
      window.clearTimeout(retryTimer);
    };
    // user 只作为首轮基线读取：setUser 后不能让 effect 重启并重复请求 /auth/me。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.id, setUser, attempt]);

  if (!localStorage.getItem('tcm_token')) return <Navigate to="/login" replace />;
  if (authState === 'failed') {
    return (
      <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh', textAlign: 'center' }}>
        <div>
          <p style={{ margin: '0 0 12px', color: 'var(--ink-muted)', fontSize: 13 }}>会话恢复失败，请确认服务可用后重试。</p>
          <Space size={8}>
            <Button size="small" onClick={() => { setAuthState('restoring'); setAttempt((value) => value + 1); }}>重试</Button>
            <Button size="small" type="link" onClick={() => clearSession(setUser)}>重新登录</Button>
          </Space>
        </div>
      </div>
    );
  }
  if (authState === 'restoring') return <RouteFallback />;
  return children;
}

function HttpErrorBridge({ children }: { children: JSX.Element }) {
  // 将 Axios 请求错误统一交给 Ant Design 的全局消息组件展示。
  const { message } = AntApp.useApp();
  useEffect(() => {
    setHttpErrorHandler((text) => message.error(text));
    return () => setHttpErrorHandler(undefined);
  }, [message]);
  return children;
}

export default function App() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AntApp
        message={{
          top: 24,
          duration: 3,
          maxCount: 3,
        }}
        notification={{
          placement: 'topRight',
          top: 28,
          duration: 4,
          maxCount: 4,
          stack: { threshold: 3 },
          showProgress: false,
          pauseOnHover: true,
        }}
      >
        <HttpErrorBridge>
          {/* 懒加载 chunk 失败或页面渲染异常时不整树卸载：chunk 失败自动重载一次，其余给可重试兜底页 */}
          <RouteErrorBoundary>
            <Suspense fallback={<RouteFallback />}>
              <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/defects/share/:token" element={<ShareDefect />} />
              {/* AI 客户端拉起的 MCP 授权页：自带登录检查，未登录跳登录后回跳本页 */}
              <Route path="/mcp-authorize" element={<McpAuthorize />} />
              <Route
                path="/"
                element={
                  <RequireAuth>
                    <AppLayout />
                  </RequireAuth>
                }
              >
                <Route index element={<Navigate to="/projects" replace />} />
                <Route path="projects" element={<Projects />} />
                <Route path="my-workspace" element={<MyWorkspace />} />
                <Route path="cases" element={<Cases />} />
                <Route path="cases/new" element={<CaseEditorPage />} />
                <Route path="cases/:id/edit" element={<CaseEditorPage />} />
                <Route path="cases/:id" element={<CaseDetail />} />
                <Route path="requirements" element={<Requirements />} />
                <Route path="prototypes" element={<Prototypes />} />
                <Route path="collaboration" element={<Collaboration />} />
                <Route path="versions" element={<Versions />} />
                <Route path="versions/:id" element={<VersionDetail />} />
                <Route path="regression" element={<Regression />} />
                <Route path="execute/:roundId" element={<Execute />} />
                <Route path="stats" element={<Stats />} />
                <Route path="reports" element={<Reports />} />
                <Route path="defects" element={<Defects />} />
                <Route path="defects/new" element={<DefectCreatePage />} />
                <Route path="defects/:id" element={<DefectDetailPage />} />
                <Route path="defects/analytics" element={<DefectAnalytics />} />
                {/* 合并模块：老路由保留重定向，历史深链/书签不失效 */}
                <Route path="quality-reports" element={<QualityReports />} />
                <Route path="records" element={<Records />} />
                <Route path="apitest" element={<ApiTest />} />
                <Route path="automation" element={<Automation />} />
                <Route path="performance" element={<Performance />} />
                <Route path="organizations" element={<Organizations />} />
                <Route path="case-reviews/:id" element={<CaseReview />} />
                <Route path="ai" element={<AiPanel />} />
                <Route path="settings" element={<Settings />} />
              </Route>
              </Routes>
            </Suspense>
          </RouteErrorBoundary>
        </HttpErrorBridge>
      </AntApp>
    </BrowserRouter>
  );
}
