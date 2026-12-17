/** 版本卡片：测试窗口、执行进度、质量信号与操作菜单（纯展示，动作由页面注入）。 */
import { Button, Dropdown, Tooltip } from 'antd';
import {
  CheckCircleOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, RollbackOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import type { VersionView } from '../model/types';

/** 卡片菜单随生命周期变化：测试中 → 可标记发布；已发布 → 可重新开启。 */
const cardMenuItems = (view: VersionView) => [
  { key: 'edit', icon: <EditOutlined />, label: '编辑信息' },
  { key: 'records', icon: <UnorderedListOutlined />, label: '执行记录' },
  view.released
    ? { key: 'reopen', icon: <RollbackOutlined />, label: '重新开启' }
    : { key: 'release', icon: <CheckCircleOutlined />, label: '标记已发布' },
  { type: 'divider' as const },
  { key: 'delete', icon: <DeleteOutlined />, label: '删除版本', danger: true },
];
interface VersionCardProps {
  view: VersionView;
  canWrite: boolean;
  formatCount: (_value: number) => string;
  onOpen: (_versionId: number) => void;
  onMenu: (view: VersionView, key: string) => void;
  onEdit: (raw: any) => void;
  onOpenFailed: (raw: any) => void;
  onStartRound: (raw: any) => void;
}

export function VersionCard({
  view,
  canWrite,
  formatCount,
  onOpen,
  onMenu,
  onEdit,
  onOpenFailed,
  onStartRound,
}: VersionCardProps) {
  return (
    <article className="version-card">
                  <div className="version-card-head">
                    <div className="version-card-name">
                      <a onClick={() => onOpen(view.raw.id)} title={view.raw.name}>{view.raw.name}</a>
                      {view.raw.code && <span className="mono version-card-code">{view.raw.code}</span>}
                    </div>
                    <div className="version-card-head-right">
                      <span className={`version-state is-${view.stateKey}`}>{view.stateLabel}</span>
                      {view.lagging && (
                        <Tooltip title="时间进度已超过执行进度，注意加紧执行">
                          <span className="version-state is-lag">进度落后</span>
                        </Tooltip>
                      )}
                      {canWrite && (
                        <Dropdown trigger={['click']} menu={{ items: cardMenuItems(view), onClick: ({ key }) => onMenu(view, key) }}>
                          <Button type="text" size="small" icon={<EllipsisOutlined />} aria-label="版本操作" />
                        </Dropdown>
                      )}
                    </div>
                  </div>

                  <div className="version-card-meta">
                    <span>负责人 {view.raw.owner || '—'}</span>
                    <span>版本 {formatCount(view.versionTotal)} 条用例</span>
                    <span>本轮 {formatCount(view.total)} 条</span>
                    <span>最近活动 {view.lastActivity}</span>
                  </div>

                  <div className="version-card-window">
                    {view.hasPlan ? (
                      <>
                        <div className="version-window-line">
                          <span className="version-window-label">测试窗口</span>
                          <span className="mono version-window-dates">{view.raw.plan_start} → {view.raw.plan_end}</span>
                          <span className={`version-window-left${view.windowOverdue ? ' is-overdue' : view.windowDue ? ' is-due' : ''}`}>{view.windowLeft}</span>
                        </div>
                        <div className="version-window-track"><i style={{ width: `${view.windowPct}%` }} /></div>
                      </>
                    ) : canWrite ? (
                      <button type="button" className="version-window-empty" onClick={() => onEdit(view.raw)}>未设置测试窗口，点击补上</button>
                    ) : (
                      <span className="version-window-empty is-static">未设置测试窗口</span>
                    )}
                  </div>

                  <div className="version-card-progress">
                    <div className="version-progress-line">
                      <span className="version-progress-label">本轮</span>
                      <div className="version-progress-track">
                        <i className={view.execRate >= 80 ? 'is-good' : view.execRate >= 50 ? 'is-mid' : 'is-low'} style={{ width: `${view.execRate}%` }} />
                      </div>
                      <span className="version-progress-num">
                        {formatCount(view.executed)}/{formatCount(view.total)} · {view.execRate}%
                        {view.statsRoundName && <em className="version-progress-round" title="执行/通过统计的口径轮次">{view.statsRoundName}</em>}
                      </span>
                    </div>
                    <div className="version-quality-line">
                      <span>本轮通过 <b className={view.passRate === null ? '' : view.passRate >= 80 ? 'is-good' : 'is-low'}>{view.passRate === null ? '—' : `${view.passRate}%`}</b></span>
                      <span>失败 <b className={view.failed ? 'is-low' : ''}>{view.failed}</b>{view.blocked > 0 && <> · 阻塞 <b>{view.blocked}</b></>} · 跳过 <b>{view.skipped}</b></span>
                      {view.openFailed > 0 && (
                        <button type="button" className="version-quality-failed" onClick={() => onOpenFailed(view.raw)}>
                          未闭环 <b className="is-low">{view.openFailed}</b>
                        </button>
                      )}
                      {view.execRate >= 100 && view.total > 0 && (
                        <Tooltip title={view.openFailed ? '本轮已完成，仍有跨轮未闭环失败用例待处理' : '本轮执行完成，可以整理测试报告了'}>
                          <span className={`version-state is-${view.openFailed ? 'lag' : 'done'}`}>{view.openFailed ? '待处理失败' : '本轮完成'}</span>
                        </Tooltip>
                      )}
                    </div>
                  </div>

                  <div className="version-card-foot">
                    <div className="version-round-chips">
                      {view.rounds.length
                        ? view.rounds.slice(0, 3).map((round) => (
                          <span key={round.id} className={`version-round-chip is-${round.status}`}>
                            {round.name} · {round.status === 'running' ? '进行中' : '已关闭'}
                          </span>
                        ))
                        : <span className="version-round-none">尚未创建轮次</span>}
                      {view.rounds.length > 3 && <span className="version-round-chip is-more">+{view.rounds.length - 3}</span>}
                    </div>
                    {canWrite && (
                      <div className="version-card-actions">
                        {!view.hasRunning && view.total > 0 && (
                          <Button size="small" onClick={() => onStartRound(view.raw)}>发起下一轮</Button>
                        )}
                        <Button size="small" type="primary" ghost onClick={() => onOpen(view.raw.id)}>进入版本</Button>
                      </div>
                    )}
                  </div>
                </article>
  );
}
