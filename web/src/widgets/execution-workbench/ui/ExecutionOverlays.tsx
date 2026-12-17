/** 执行工作台覆盖层：用例列表抽屉、用例维护/批量维护弹窗与执行记录详情。 */
import { Descriptions, Modal, Tag } from 'antd';
import { BugOutlined, LinkOutlined } from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import { executionModeTag, RESULT_MAP } from '../../../entities/execution';
import { CaseBatchMaintainModal } from '../../../features/execution-case-batch';
import { CaseMaintainModal } from '../../../features/execution-case-maintain';
import { CaseDrawer } from '../../../features/execution-case';
import { formatDate } from '../../../shared/lib/date';
import { isSystemAdmin } from '../../../shared/lib/permissions';
import { markdownComponents } from './markdownComponents';
import type { ExecutionWorkbenchModel } from '../model/useExecutionWorkbench';
import type { ExecutionWorkbenchActions } from '../model/useExecutionActions';

interface ExecutionOverlaysProps {
  wb: ExecutionWorkbenchModel;
  actions: ExecutionWorkbenchActions;
}

export function ExecutionOverlays({ wb, actions }: ExecutionOverlaysProps) {
  const {
    drawerOpen,
    cases,
    filteredDrawerCases,
    displayRecordMap,
    idx,
    roundWritable,
    saving,
    selectedBatch,
    setSelectedBatch,
    executedCount,
    caseListKeyword,
    setCaseListKeyword,
    caseListResult,
    setCaseListResult,
    moduleOptions,
    caseListModules,
    setCaseListModules,
    maintainOpen,
    setMaintainOpen,
    caseItem,
    record,
    stateMap,
    caseHasExecution,
    setCases,
    message,
    batchMaintainOpen,
    setBatchMaintainOpen,
    batchSelectedCases,
    batchExecutedCaseIds,
    user,
    selectedHistoryRecord,
    setSelectedHistoryRecord,
    version,
    roundId,
  } = wb;

  return (
    <>
      <CaseDrawer
        open={drawerOpen}
        cases={cases}
        visibleCases={filteredDrawerCases}
        recordMap={displayRecordMap}
        currentIndex={idx}
        roundWritable={roundWritable}
        saving={saving}
        selectedBatch={selectedBatch}
        executedCount={executedCount}
        keyword={caseListKeyword}
        resultFilter={caseListResult}
        moduleOptions={moduleOptions}
        moduleFilter={caseListModules}
        onModuleFilterChange={setCaseListModules}
        onClose={actions.closeDrawer}
        onSelectIndex={actions.selectCaseFromDrawer}
        onBatchResult={actions.handleBatchResult}
        onSelectedBatchChange={setSelectedBatch}
        onKeywordChange={setCaseListKeyword}
        onResultFilterChange={setCaseListResult}
        onAiBatchMaintain={() => setBatchMaintainOpen(true)}
      />

      <CaseMaintainModal
        open={maintainOpen && Boolean(caseItem)}
        roundId={Number(roundId)}
        caseItem={caseItem}
        recordId={record?.id || (caseItem ? stateMap[caseItem.key]?.latest_record_id : null) || null}
        executedInRound={caseHasExecution}
        onClose={() => setMaintainOpen(false)}
        onSaved={(payload) => {
          setMaintainOpen(false);
          if (payload.snapshot_synced && caseItem) {
            // 只更新本地同一用例的所有端实例，保持当前第 X/N 条、备注草稿与滚动位置不变
            setCases((prev) => prev.map((item) => (item.id === caseItem.id
              ? {
                ...item,
                title: payload.title,
                precondition: payload.precondition,
                steps: payload.steps,
                expected: payload.expected,
                updated_at: payload.updated_at,
              }
              : item)));
            message.success('已更新用例，并同步本轮未执行实例的快照');
          } else {
            message.success('已更新用例库；本轮冻结内容保持不变，修改从下一轮生效');
          }
        }}
        onUndone={(payload) => {
          if (payload.snapshot_restored && caseItem) {
            setCases((prev) => prev.map((item) => (item.id === caseItem.id
              ? {
                ...item,
                title: payload.title,
                precondition: payload.precondition,
                steps: payload.steps,
                expected: payload.expected,
                updated_at: payload.updated_at,
              }
              : item)));
            message.success('已撤销上次维护，本轮快照已恢复');
          } else {
            message.success('已撤销上次维护；本轮快照未变，仅恢复用例库');
          }
        }}
      />

      <CaseBatchMaintainModal
        open={batchMaintainOpen}
        roundId={Number(roundId)}
        cases={batchSelectedCases}
        executedCaseIds={batchExecutedCaseIds}
        userName={user?.display_name}
        userRole={user?.role}
        isSystemAdmin={isSystemAdmin(user)}
        onClose={() => setBatchMaintainOpen(false)}
        onApplied={(payload) => {
          if (!payload.snapshot_synced) return;
          setCases((prev) => prev.map((item) => (item.id === payload.caseId
            ? {
              ...item,
              title: payload.title,
              precondition: payload.precondition,
              steps: payload.steps,
              expected: payload.expected,
              updated_at: payload.updated_at,
            }
            : item)));
        }}
      />

      <Modal
        title="执行记录详情"
        open={Boolean(selectedHistoryRecord)}
        onCancel={() => setSelectedHistoryRecord(null)}
        footer={null}
        width={720}
      >
        {selectedHistoryRecord && (
          <div className="exec-record-modal">
            <Descriptions bordered size="small" column={2}>
              <Descriptions.Item label="执行类型">
                <Tag color={executionModeTag(selectedHistoryRecord.execution_mode).color}>{executionModeTag(selectedHistoryRecord.execution_mode).label}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="执行版本">{selectedHistoryRecord.version_name || version?.name || '未知版本'}</Descriptions.Item>
              <Descriptions.Item label="执行轮次">{selectedHistoryRecord.round_name || '—'}</Descriptions.Item>
              <Descriptions.Item label="执行时间">{formatDate(selectedHistoryRecord.executed_at, 'YYYY-MM-DD HH:mm:ss')}</Descriptions.Item>
              <Descriptions.Item label="执行人">{selectedHistoryRecord.executor || '未署名执行人'}</Descriptions.Item>
              <Descriptions.Item label="执行状态">
                <Tag color={RESULT_MAP[selectedHistoryRecord.result]?.color}>{RESULT_MAP[selectedHistoryRecord.result]?.label || selectedHistoryRecord.result}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="耗时">{(Number(selectedHistoryRecord.duration_ms || 0) / 1000).toFixed(1)}s</Descriptions.Item>
            </Descriptions>
            <div className="exec-record-modal-section">
              <div className="exec-record-modal-label">执行备注</div>
              <div className="exec-record-modal-note msg-markdown">
                {selectedHistoryRecord.note ? (selectedHistoryRecord.execution_mode === 'automation' ? <div style={{ whiteSpace: 'pre-wrap' }}>{selectedHistoryRecord.note}</div> : <ReactMarkdown components={markdownComponents}>{selectedHistoryRecord.note}</ReactMarkdown>) : <span className="muted">暂无备注</span>}
              </div>
            </div>
            {selectedHistoryRecord.defect_url && (
              <div className="exec-record-modal-section">
                <div className="exec-record-modal-label">缺陷链接</div>
                <a href={selectedHistoryRecord.defect_url} target="_blank" rel="noopener noreferrer" className="exec-history-defect">
                  <LinkOutlined /> 打开缺陷链接
                </a>
              </div>
            )}
            {selectedHistoryRecord.defect_id && (
              <div className="exec-record-modal-section">
                <div className="exec-record-modal-label">内部缺陷</div>
                <a href={`/defects?open=${selectedHistoryRecord.defect_id}`} className="exec-history-defect">
                  <BugOutlined /> {selectedHistoryRecord.defect_no || `缺陷 #${selectedHistoryRecord.defect_id}`} {selectedHistoryRecord.defect_status ? `· ${selectedHistoryRecord.defect_status}` : ''}
                </a>
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
