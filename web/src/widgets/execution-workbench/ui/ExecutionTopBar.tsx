/** 执行工作台顶栏：返回/留言入口、执行范围、执行进度与 AI 推断待审核入口。 */
import { useState, type ReactNode } from 'react';
import { Badge, Button, Progress, Tag, Tooltip } from 'antd';
import { AuditOutlined, MessageOutlined, RollbackOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { CaseCollaborationDrawer } from '../../../features/case-collaboration';
import { BackfillDraftDrawer } from './BackfillDraftDrawer';
import type { ExecutionWorkbenchModel } from '../model/useExecutionWorkbench';
import type { ExecutionWorkbenchActions } from '../model/useExecutionActions';

interface ExecutionTopBarProps {
  wb: ExecutionWorkbenchModel;
  actions: ExecutionWorkbenchActions;
  children: ReactNode;
}

export function ExecutionTopBar({ wb, actions, children }: ExecutionTopBarProps) {
  const {
    version,
    round,
    caseItem,
    collabOpen,
    setCollabOpen,
    setDrawerOpen,
    execScopeActive,
    execScopeCases,
    cases,
    scopeModulesLabel,
    currentInScope,
    executedCount,
    progress,
    executionCounts,
    backfillDrafts,
    setCaseListModules,
  } = wb;
  /** 推断草稿审核改抽屉：不占执行区主视野，点入口才展开。 */
  const [backfillOpen, setBackfillOpen] = useState(false);

  return (
    <>
      <header className="exec-topbar">
        <span className="exec-brand-mark" aria-hidden="true">T</span>
        <nav className="exec-breadcrumb" aria-label="当前位置">
          <span>测试集</span><span>/</span><span>{version?.name || '版本测试'}</span><span>/</span><span>{round?.name || '执行轮次'}</span><span>/</span><strong>用例详情</strong>
        </nav>
        <div className="exec-topbar-spacer" />
        <Tooltip title="返回版本">
          <Button className="exec-return-button" type="text" icon={<RollbackOutlined />} aria-label="返回版本" onClick={() => void actions.leaveExecution()} />
        </Tooltip>
        <div className="exec-topbar-actions">
          <Tooltip title="留言与动态">
            <Button type="text" icon={<MessageOutlined />} aria-label="留言与动态" disabled={!caseItem} onClick={() => setCollabOpen(true)} />
          </Tooltip>
          {backfillDrafts.length > 0 && (
            <Tooltip title="AI 未经实际执行推断出的判定，需人工确认后才写入执行记录">
              <Badge count={backfillDrafts.length} size="small" offset={[4, -4]}>
                <Button icon={<AuditOutlined />} onClick={() => setBackfillOpen(true)}>推断待审核</Button>
              </Badge>
            </Tooltip>
          )}
          <Button icon={<UnorderedListOutlined />} onClick={() => setDrawerOpen(true)}>用例列表</Button>
        </div>
      </header>
      {caseItem && <CaseCollaborationDrawer caseId={caseItem.id} open={collabOpen} onClose={() => setCollabOpen(false)} />}
      <BackfillDraftDrawer open={backfillOpen} onClose={() => setBackfillOpen(false)} wb={wb} actions={actions} />

      <main className="exec-workspace-body">
        <section className="exec-scope-header" aria-label="执行范围">
          <div className="exec-scope-title">
            <h1>{version?.name || '版本测试'}</h1>
            <div>
              <Tag color={round?.status === 'running' ? 'success' : 'default'}>{round?.status === 'running' ? '进行中' : '已关闭'}</Tag>
              <span>{round?.name} · {round?.status === 'running' ? '可记录结果' : '只读查看'}</span>
              {execScopeActive && (
                <Tooltip title="执行范围已限定：点击结果、上一条/下一条只在所选模块内前进，轮次统计仍按整轮计算">
                  <Tag
                    className="exec-scope-chip"
                    color="processing"
                    closable
                    onClose={(event) => { event.preventDefault(); setCaseListModules([]); }}
                  >
                    <span className="exec-scope-chip-text" title={scopeModulesLabel}>范围 {execScopeCases.length}/{cases.length} 条 · {scopeModulesLabel}</span>
                  </Tag>
                </Tooltip>
              )}
              {execScopeActive && !currentInScope && (
                <Tooltip title="当前展示的用例不在执行范围内；点击结果后会在所选模块内继续前进">
                  <Tag color="warning" className="exec-scope-chip">当前用例不在范围内</Tag>
                </Tooltip>
              )}
            </div>
          </div>
          <div className="exec-progress-summary">
            <div className="exec-progress-label"><span>执行进度</span><b>{executedCount}</b><span>/ {cases.length} 已执行</span></div>
            <Progress percent={progress} showInfo={false} strokeColor="#2e6be6" trailColor="#e1e5eb" size="small" />
            <div className="exec-progress-states">
              <span className="is-passed">通过 {executionCounts.passed}</span>
              <span className="is-failed">失败 {executionCounts.failed}</span>
              <span className="is-blocked">阻塞 {executionCounts.blocked}</span>
              <span className="is-skipped">跳过 {executionCounts.skipped}</span>
            </div>
          </div>
        </section>

        {children}
      </main>
    </>
  );
}
