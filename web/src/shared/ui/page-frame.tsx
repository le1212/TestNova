/** 页面布局基础组件，统一标题区和工作区的结构。 */
import { ReactNode } from 'react';

interface PageFrameProps {
  title: string;
  /** 仅承载项目、数量、口径等上下文，不复述标题或解释页面功能。 */
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function PageFrame({ title, subtitle, actions, children, className = '' }: PageFrameProps) {
  return (
    <div className={`page-shell ${className}`.trim()}>
      <header className="page-header">
        <div className="page-heading">
          <h2 className="page-title">{title}</h2>
          {subtitle && <div className="page-sub">{subtitle}</div>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      <main className="page-main">{children}</main>
    </div>
  );
}

export function MetricStrip({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`metric-strip ${className}`.trim()}>{children}</div>;
}

export function Metric({ label, value, tone = 'default', hint, onClick }: { label: string; value: ReactNode; tone?: 'default' | 'success' | 'warning' | 'danger' | 'accent'; hint?: ReactNode; onClick?: () => void }) {
  const interactive = Boolean(onClick);
  return (
    <div
      className={`metric metric-${tone}${interactive ? ' metric-clickable' : ''}`}
      onClick={onClick}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={interactive ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick?.(); } } : undefined}
    >
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
      {hint && <div className="metric-hint">{hint}</div>}
    </div>
  );
}

export function WorkspaceSection({ title, extra, children, className = '' }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`workspace-section ${className}`.trim()}>
      {(title || extra) && <div className="workspace-section-head"><div className="workspace-section-title">{title}</div>{extra && <div>{extra}</div>}</div>}
      {children}
    </section>
  );
}
