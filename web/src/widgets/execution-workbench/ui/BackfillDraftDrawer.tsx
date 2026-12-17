/** AI 回填草稿审核抽屉：纯推断判定的待审核列表与单条/批量应用、拒绝。 */
import { useEffect } from 'react';
import { Button, Drawer, Empty, Popconfirm, Space, Tag } from 'antd';
import { RESULT_MAP } from '../../../entities/execution';
import type { ExecutionWorkbenchModel } from '../model/useExecutionWorkbench';
import type { ExecutionWorkbenchActions } from '../model/useExecutionActions';

interface BackfillDraftDrawerProps {
  open: boolean;
  onClose: () => void;
  wb: ExecutionWorkbenchModel;
  actions: ExecutionWorkbenchActions;
}

export function BackfillDraftDrawer({ open, onClose, wb, actions }: BackfillDraftDrawerProps) {
  const { backfillDrafts, backfillBusyId, backfillBulkBusy, roundWritable } = wb;

  // 审核完最后一条后入口按钮会消失：抽屉必须随之收起，否则停在空态无处可去
  useEffect(() => {
    if (open && backfillDrafts.length === 0) onClose();
  }, [open, backfillDrafts.length, onClose]);

  return (
    <Drawer
      title={(
        <span className="exec-backfill-title">
          AI 推断待审核
          <Tag color="processing" style={{ marginInlineEnd: 0 }}>{backfillDrafts.length} 条</Tag>
        </span>
      )}
      placement="right"
      width={640}
      open={open}
      onClose={onClose}
      destroyOnHidden
    >
      {backfillDrafts.length === 0 ? (
        <Empty description="暂无待审核的推断判定" />
      ) : (
        <>
          <div className="exec-backfill-head">
            <span className="exec-backfill-hint">以下判定未经实际执行，仅凭分析推断；确认后才写入执行记录</span>
            <Space size={8}>
              <Popconfirm
                title={`应用全部 ${backfillDrafts.length} 条建议？`}
                description="将逐条写入执行记录（与手动提交同源校验），失败项会单独回报。"
                onConfirm={() => void actions.applyAllBackfillDrafts()}
              >
                <Button size="small" type="primary" loading={backfillBulkBusy === 'apply'} disabled={!roundWritable || Boolean(backfillBulkBusy)}>全部应用</Button>
              </Popconfirm>
              <Popconfirm
                title={`拒绝全部 ${backfillDrafts.length} 条建议？`}
                description="只留痕，不写执行记录。"
                onConfirm={() => void actions.rejectAllBackfillDrafts()}
              >
                <Button size="small" loading={backfillBulkBusy === 'reject'} disabled={!roundWritable || Boolean(backfillBulkBusy)}>全部拒绝</Button>
              </Popconfirm>
            </Space>
          </div>
          <ul className="exec-backfill-list">
            {backfillDrafts.map((item: any) => (
              <li key={item.id} className="exec-backfill-item">
                <div className="exec-backfill-main">
                  <div className="exec-backfill-line">
                    <button type="button" className="exec-backfill-case" onClick={() => { actions.jumpToDraftCase(item); onClose(); }}>
                      {item.case_title}
                    </button>
                    <Tag color={RESULT_MAP[item.proposed_result]?.color} style={{ marginInlineEnd: 0 }}>
                      建议{RESULT_MAP[item.proposed_result]?.label || item.proposed_result}
                    </Tag>
                    <span className="exec-backfill-meta">
                      {item.endpoint_name} · 当前{item.current_result ? RESULT_MAP[item.current_result]?.label || item.current_result : '未执行'}
                    </span>
                  </div>
                  <p className="exec-backfill-reason">{item.reason}</p>
                </div>
                <Space size={8} className="exec-backfill-actions">
                  <Button size="small" type="primary" loading={backfillBusyId === item.id} disabled={!roundWritable} onClick={() => void actions.applyBackfillDraft(item)}>
                    应用
                  </Button>
                  <Popconfirm title="拒绝该回填建议？" description="拒绝后不写入执行记录，AI 可重新提议。" onConfirm={() => void actions.rejectBackfillDraft(item)}>
                    <Button size="small" disabled={!roundWritable || backfillBusyId === item.id}>拒绝</Button>
                  </Popconfirm>
                </Space>
              </li>
            ))}
          </ul>
        </>
      )}
    </Drawer>
  );
}
