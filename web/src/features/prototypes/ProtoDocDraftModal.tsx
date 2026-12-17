/**
 * 从原型画板生成需求文档草稿（批次四）：选原型与画板 → 后台视觉生成 → 人工预览编辑 → 确认落库。
 * AI 只产出草稿；落库走人工写入通道（服务端 /prototypes/draft-requirement/confirm），并自动建立章节↔画板绑定。
 *
 * 去重与更新（本弹窗的核心语义）：预览阶段调用 /prototypes/draft-requirement/plan 做服务端比对，
 * 与目标文档已有章节匹配上的草稿章节默认「更新原章节」（只替换正文，不重复追加），
 * 只有真正的新章节才追加到文末；草稿内部的同标题章节先合并。匹配规则只在服务端实现一份，
 * 前端只消费结果与逐章动作，避免预览与落库口径漂移。
 *
 * 供原型查看器与需求管理空态两个入口复用；弹窗自持任务轮询，中途关闭不丢结果（latest 恢复）。
 */
import { App as AntApp, Button, Modal, Space, Tag } from 'antd';
import { FileTextOutlined, RobotOutlined } from '@ant-design/icons';
import { useProtoDocFlow } from './model/useProtoDocFlow';
import { useProtoDocPlan } from './model/useProtoDocPlan';
import { useProtoDocConfirm } from './model/useProtoDocConfirm';
import ProtoDocSelectStep from './ui/ProtoDocSelectStep';
import ProtoDocPreviewStep from './ui/ProtoDocPreviewStep';
import { normalizeDocName, prototypeNames, type ProtoDocDraftModalProps } from './lib/protoDocDraftHelpers';

export default function ProtoDocDraftModal({ open, projectId, initialPrototypeId, onClose, onCreated }: ProtoDocDraftModalProps) {
  const { message } = AntApp.useApp();
  const flow = useProtoDocFlow({ open, projectId, initialPrototypeId });
  const {
    step,
    prototypes,
    protoId,
    boards,
    boardsLoading,
    selectedIds,
    setSelectedIds,
    boardFilter,
    setBoardFilter,
    docName,
    setDocName,
    mode,
    setMode,
    generatePoints,
    setGeneratePoints,
    docs,
    targetId,
    setTargetId,
    starting,
    taskId,
    confirming,
    restoreCandidate,
    applyPrototypeTarget,
    choosePrototype,
    resumeDraft,
    discardRestoreCandidate,
    matchedBoards,
    allSelected,
    startGenerate,
    cancelTask,
    prototypeGuard, planReady, planLoading, planError,
  } = flow;

  const plan = useProtoDocPlan(flow, {
    projectId, generatePoints, docName, docs, prototypes, protoId, onClose, onCreated, message,
  });
  const {
    stats,
    backToSelect,
    switchToCreateDoc,
  } = plan;

  const { confirmPersist, consumeDraftTask } = useProtoDocConfirm(flow, plan, { projectId, onClose, onCreated, message });

  const duplicateDoc = mode === 'create' && docName.trim()
    ? docs.find((doc) => normalizeDocName(doc.name) === normalizeDocName(docName))
    : null;

  const selectedPrototype = protoId ? prototypes.find((item) => item.id === protoId) : undefined;
  const targetDoc = docs.find((doc) => doc.id === targetId) || null;
  const targetDocPrototypes = targetDoc?.prototype_ids || [];
  /** 目标文档已绑定原型但没有当前原型：继续追加一定混写，选中阶段就提示（服务端 confirm 会硬拦） */
  const targetMismatch = Boolean(
    mode === 'append'
    && selectedPrototype
    && targetDoc
    && targetDocPrototypes.length > 0
    && !targetDocPrototypes.includes(selectedPrototype.id)
  );
  /** 存量已混写文档：目标文档绑定了多个原型，继续写入会保持混合状态 */
  const targetMixed = mode === 'append' && targetDocPrototypes.length > 1;
  /** 当前原型是否已有专属文档：没有时默认新建，并解释为什么不追加 */
  const prototypeDocs = selectedPrototype
    ? docs.filter((doc) => (doc.prototype_ids || []).includes(selectedPrototype.id))
    : [];
  const prototypeNamesOfIds = (ids: number[]) => ids
    .map((id) => prototypes.find((item) => item.id === id)?.name || `原型 #${id}`)
    .join('、');

  return (
    <Modal
      title={
        <Space size={8}>
          <FileTextOutlined />
          <span>从原型生成需求文档</span>
          {taskId && starting && <Tag color="processing">后台生成中…</Tag>}
        </Space>
      }
      open={open}
      width={800}
      destroyOnClose
      maskClosable={false}
      onCancel={onClose}
      footer={
        step === 'select' ? [
          starting ? (
            <Button key="cancel" danger onClick={() => void cancelTask()}>取消任务</Button>
          ) : (
            <Button key="cancel" onClick={onClose}>取消</Button>
          ),
          <Button key="go" type="primary" icon={<RobotOutlined />} disabled={!protoId || !selectedIds.length} loading={starting} onClick={() => void startGenerate()}>
            {starting ? '后台生成中…' : `开始生成（已选 ${selectedIds.length} 个画板）`}
          </Button>,
        ] : [
          <Button key="back" disabled={confirming} onClick={backToSelect}>返回重选</Button>,
          <Button
            key="ok"
            type="primary"
            loading={confirming}
            disabled={!planReady || planLoading || (stats.writable > 0 && Boolean(prototypeGuard.conflict))}
            onClick={() => void confirmPersist()}
          >
            {planError
              ? '校验失败，请重试'
              : !planReady
                ? '正在校验章节…'
                : stats.writable && prototypeGuard.conflict
                  ? '请先解决原型归属冲突'
                  : stats.writable
                    ? `确认落库（${stats.actionSummary}）`
                    : '无变更，标记完成'}
          </Button>,
        ]
      }
    >
      {step === 'select' ? (
        <ProtoDocSelectStep
          restoreCandidate={restoreCandidate}
          resumeDraft={resumeDraft}
          discardRestoreCandidate={discardRestoreCandidate}
          protoId={protoId}
          boardsLoading={boardsLoading}
          choosePrototype={choosePrototype}
          prototypes={prototypes}
          boards={boards}
          selectedIds={selectedIds}
          setSelectedIds={setSelectedIds}
          allSelected={allSelected}
          boardFilter={boardFilter}
          setBoardFilter={setBoardFilter}
          matchedBoards={matchedBoards}
          docs={docs}
          mode={mode}
          setMode={setMode}
          targetId={targetId}
          setTargetId={setTargetId}
          selectedPrototype={selectedPrototype}
          docName={docName}
          setDocName={setDocName}
          generatePoints={generatePoints}
          setGeneratePoints={setGeneratePoints}
          targetMismatch={targetMismatch}
          targetMixed={targetMixed}
          prototypeDocs={prototypeDocs}
          prototypeNamesOfIds={prototypeNamesOfIds}
          targetDocPrototypes={targetDocPrototypes}
          switchToCreateDoc={switchToCreateDoc}
          applyPrototypeTarget={applyPrototypeTarget}
          duplicateDoc={duplicateDoc}
        />
      ) : (
        <ProtoDocPreviewStep flow={flow} plan={plan} local={{ duplicateDoc, selectedPrototype, targetDoc, targetDocPrototypes, targetMismatch, targetMixed, prototypeDocs, prototypeNamesOfIds }} />
      )}
    </Modal>
  );
}
