/** 业务场景工作台：把需求点按业务顺序串成场景链，覆盖口径与需求点用例派生一致。 */
import { memo, useCallback } from 'react';
import { App as AntApp, Modal, Empty } from 'antd';
import { useStore } from '../../../entities/session';
import { useScenarioData } from '../model/useScenarioData';
import { useScenarioCrud } from '../model/useScenarioCrud';
import { useScenarioCaseFlow } from '../model/useScenarioCaseFlow';
import { ScenarioListPane } from './ScenarioListPane';
import { ScenarioDraftReview } from './ScenarioDraftReview';
import { ScenarioDialogs } from './ScenarioDialogs';
import { ScenarioDetailPane } from './ScenarioDetailPane';
import type { RequirementPoint, RequirementScenario } from '../../../entities/requirement';


interface RequirementScenarioModalProps {
  open: boolean;
  docId: number | null;
  docName: string;
  /** 文档端归属（迁移042）：生成用例导入时继承给涉及端 */
  docEndpointId?: number | null;
  docEndpointName?: string | null;
  points: RequirementPoint[];
  onClose: () => void;
  /** 用例导入后刷新需求点与文档覆盖统计 */
  onCasesImported: () => void;
}

function RequirementScenarioModal({ open, docId, docName, docEndpointId, docEndpointName, points, onClose, onCasesImported }: RequirementScenarioModalProps) {
  const { project } = useStore();
  const { message } = AntApp.useApp();
  const data = useScenarioData({ open, docId, message });
  const { scenarios, loading, selectedId, setSelectedId, reload, selected, e2eUncovered, e2eMainUncovered } = data;

  const crud = useScenarioCrud({ open, docId, points, projectId: project?.id, message, reload, selected });
  const {
    form, formOpen, setFormOpen, editingScenario, pointOptions, pendingPointIds, setPendingPointIds, freeStep, setFreeStep,
    drafts, setDrafts, adopting, extractTask, extractStarting, extractCancelling,
    openCreate, openEdit, submitScenario, deleteScenario, appendPoints, appendFreeStep,
    removeItem, moveItem, startExtract, cancelExtract, setDraftStep, updateDraft, adoptDrafts,
  } = crud;

  const flow = useScenarioCaseFlow({
    open, docId, projectId: project?.id, message, reload, selectedId, e2eUncovered, e2eMainUncovered,
    onCasesImported, docEndpointId, docEndpointName,
  });
  const {
    genCases, genMode, previewCase, setPreviewCase, genLoading, genPanelRef,
    precheck, setPrecheck, genImporting, batchOpen, setBatchOpen, batchScope, setBatchScope,
    batchStarting, batchCancelling, batchTask, batchFailures, batchMode,
    generateCases, removeGenCase, openBatch, startBatch, cancelBatch, retryFailedBatch, useExistingCases, importGenCases,
  } = flow;

  const batchTargets = batchScope === 'all' ? e2eUncovered : e2eMainUncovered;

  return (
    <Modal
      title={`业务场景 · ${docName}`}
      open={open}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
      width="min(1240px, calc(100vw - 32px))"
      styles={{ body: { height: 'min(760px, calc(100vh - 132px))', minHeight: 480, padding: 0, overflow: 'hidden' } }}
    >
      <div className="scenario-workspace">
        <ScenarioListPane
          scenarios={scenarios}
          loading={loading}
          docId={docId}
          selectedId={selectedId}
          draftsEmpty={!drafts.length}
          extractTask={extractTask}
          extractStarting={extractStarting}
          extractCancelling={extractCancelling}
          batchTask={batchTask}
          batchStarting={batchStarting}
          onOpenCreate={openCreate}
          onStartExtract={startExtract}
          onCancelExtract={cancelExtract}
          onOpenBatch={openBatch}
          onSelect={setSelectedId}
          onClearDrafts={() => setDrafts([])}
        />


        <section className="scenario-detail-pane">
          {drafts.length ? (
            <ScenarioDraftReview
              drafts={drafts}
              points={points}
              pointOptions={pointOptions}
              adopting={adopting}
              onDiscard={() => setDrafts([])}
              onAdopt={adoptDrafts}
              onUpdateDraft={updateDraft}
              onSetDraftStep={setDraftStep}
              onRemoveDraft={(index) => setDrafts((prev) => prev.filter((_draft, i) => i !== index))}
            />
          ) : selected ? (
            <ScenarioDetailPane
              selected={selected!}
              genLoading={genLoading}
              batchTask={batchTask}
              batchMode={batchMode}
              batchFailures={batchFailures}
              retryFailedBatch={retryFailedBatch}
              genCases={genCases}
              genMode={genMode}
              genImporting={genImporting}
              importGenCases={importGenCases}
              genPanelRef={genPanelRef}
              setPreviewCase={setPreviewCase}
              generateCases={generateCases}
              openEdit={openEdit}
              deleteScenario={deleteScenario}
              moveItem={moveItem}
              removeItem={removeItem}
              pendingPointIds={pendingPointIds}
              setPendingPointIds={setPendingPointIds}
              pointOptions={pointOptions}
              appendPoints={appendPoints}
              freeStep={freeStep}
              setFreeStep={setFreeStep}
              appendFreeStep={appendFreeStep}
              removeGenCase={removeGenCase}
            />
          ) : (
            <div className="scenario-detail-empty">
              <Empty description="选择左侧业务场景查看步骤链，或新建 / AI 提取场景" />
            </div>
          )}
        </section>
      </div>

      <ScenarioDialogs
        form={form}
        formOpen={formOpen}
        editingScenario={editingScenario}
        setFormOpen={setFormOpen}
        onSubmitScenario={submitScenario}
        precheck={precheck}
        setPrecheck={setPrecheck}
        selected={selected}
        generateCases={generateCases}
        onUseExistingCases={useExistingCases}
        batchOpen={batchOpen}
        setBatchOpen={setBatchOpen}
        batchTask={batchTask}
        batchCancelling={batchCancelling}
        cancelBatch={cancelBatch}
        batchStarting={batchStarting}
        batchTargets={batchTargets}
        startBatch={startBatch}
        batchScope={batchScope}
        setBatchScope={setBatchScope}
        e2eMainUncovered={e2eMainUncovered}
        e2eUncovered={e2eUncovered}
        previewCase={previewCase}
        setPreviewCase={setPreviewCase}
      />
    </Modal>
  );
}

export default memo(RequirementScenarioModal);
