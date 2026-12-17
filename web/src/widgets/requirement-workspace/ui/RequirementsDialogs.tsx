/** 需求管理：编辑/导入/分析等弹窗。
 *  信息架构按"缺口驱动"组织：驾驶舱看缺口 → 需求点列表定位 → 就地展开追溯链 → 工作台补齐。 */
import { Alert, Input, Select, Tag, Modal, Form, App as AntApp } from 'antd';

import { applyPointPolish as applyPointPolishRequest, readDocSummary, runPointPolish as runPointPolishRequest } from '../../../entities/requirement';

import MindMap from './MindMap';
import { AiCaseParseDrawer } from '../../../features/ai';

import { RequirementImportPreviewModal } from '../../../features/requirement-import';
import { RequirementFixPlanDrawer } from '../../../features/requirement-fixplan';
import { RequirementPointDrawer } from '../../../features/requirement-point-detail';
import RequirementPointExpanded from './RequirementPointExpanded';
import { RequirementCasePicker } from '../../../features/requirement-case-picker';
import RequirementPointsTable from './RequirementPointsTable';
import { RequirementReader } from '../../../features/requirement-reader';
import { ProtoDocDraftModal, PrototypeViewer } from '../../../features/prototypes';
import { RequirementScenarioModal } from '../../../features/requirement-scenario';
import RequirementCoverageHeader from './RequirementCoverageHeader';
import { RequirementQualityDrawer } from '../../../features/requirement-quality';
import { DocSummaryDrawer } from '../../../features/requirement-summary';
import { TestPointWorkbenchDrawer } from '../../../features/requirement-point-workbench';
import { BatchCaseGenerationDrawer } from '../../../features/requirement-case-generation';
import type { RequirementsView } from '../model/requirementsView';
import { RAW_OUTLINE_INDENT_STEP, RAW_OUTLINE_PREVIEW_LIMIT, OUTLINE_RULE_LABELS } from '../model/requirementsShared';
import KeywordSearchInput from './KeywordSearchInput';
import { PRIORITY_COLOR, PRIORITY_OPTIONS, STATUS_MAP } from '../../../entities/requirement';


export default function RequirementsDialogs({ view }: { view: RequirementsView }) {
  const {
    project,
    message,
    docId,
    setDocId,
    protoDraftOpen,
    setProtoDraftOpen,
    points,
    docOpen,
    setDocOpen,
    aiDrawerOpen,
    editingDoc,
    focusRawOnOpen,
    rawPreview,
    rawPreviewLoading,
    rawPreviewFailed,
    pointOpen,
    setPointOpen,
    editingPoint,
    setSelectedPointIds,
    workbenchOpen,
    workbenchCaseTaskId,
    setWorkbenchCaseTaskId,
    workbenchScope,
    batchGenOpen,
    setBatchGenOpen,
    batchGenPointIds,
    setBatchGenPointIds,
    batchGenTaskId,
    setBatchGenTaskId,
    qualityReport,
    qualityCheckedAt,
    qualityLoading,
    qualityOpen,
    summaryOpen,
    setSummaryOpen,
    setDocSummaryStatus,
    commentOpen,
    setCommentOpen,
    commentPoint,
    pointCases,
    comments,
    commentText,
    setCommentText,
    commentSending,
    pointTestPoints,
    pointAnalysis,
    pointAnalysisLoading,
    pointPolish,
    pointPolishLoading,
    polishApplying,
    casePickerPoint,
    setCasePickerPoint,
    mapOpen,
    setMapOpen,
    scenarioOpen,
    rawOpen,
    protoOpen,
    setProtoOpen,
    protoInitialId,
    rawFocusPointId,
    rawFocusSectionId,
    rawFocusAnnotationId,
    rawGenerating,
    docForm,
    pointForm,
    rawDraft,
    rawDraftTooLong,
    loadDocs,
    saveDoc,
    savePoint,
    handleCasesLinked,
    openCasePicker,
    casePickerTargetIds,
    closeWorkbench,
    extractPointTestPoints,
    runPointAnalysis,
    runPointPolish,
    applyPointPolish,
    discardPointPolish,
    importPreview,
    setImportPreview,
    importSaving,
    importName,
    setImportName,
    structuring,
    structureApplied,
    structureTaskId,
    fixPlanOpen,
    sendComment,
    setImportRow,
    confirmImport,
    aiStructureImport,
    cancelStructureTask,
    restoreRulePoints,
    closeFixPlan,
    openFixPlan,
    handleFixPlanApplied,
    current,
    currentDocSections,
    openRawReader,
    supplyRawFromReader,
    generateRawFromReader,
    handleCasesImported,
    handleBatchTaskHandled,
    pointTitleById,
    closeScenario,
    closeAiDrawer,
    closeReader,
    openPointFromReader,
    locateQualityIssue,
    closeQuality,
    getAiPageContext,
    updateCommentPointStatus,
    editCommentPoint,
    deleteCommentPoint,
    analysisSections,
  } = view;
  return (
<>
      <Modal
        className="requirements-doc-modal"
        title={editingDoc ? '编辑需求文档' : '新建需求文档'}
        open={docOpen}
        onCancel={() => setDocOpen(false)}
        onOk={() => docForm.submit()}
        destroyOnHidden
        width="min(760px, calc(100vw - 32px))"
      >
        <Form form={docForm} layout="vertical" onFinish={saveDoc} style={{ marginTop: 16 }}>
          <Form.Item name="name" label="需求名称" rules={[{ required: true, message: '请输入需求名称' }]}>
            <Input placeholder="如：员工端需求基线" />
          </Form.Item>
          <Form.Item name="version" label="版本"><Input placeholder="如：v1.0" /></Form.Item>
          <Form.Item name="description" label="需求概述"><Input.TextArea rows={3} /></Form.Item>
          <Form.Item
            name="raw_content"
            label="需求原文（Markdown / 纯文本）"
            extra={
              <div className="requirements-raw-preview">
                <span className="requirements-raw-hint">
                  「查看原文」的目录、章节定位、覆盖联动与批注都按章节划分；原文粘贴后会自动整理出章节，不需要手工加 # 号。留空表示该文档暂无原文。
                </span>
                {rawPreviewLoading && (
                  <span className="requirements-raw-hint is-count">正在整理原文…</span>
                )}
                {!rawPreviewLoading && rawPreview && rawPreview.section_count > 0 && (
                  <>
                    <span className="requirements-raw-hint is-count">
                      {rawPreview.inserted > 0
                        ? `已自动整理出 ${rawPreview.section_count} 个章节（新增 ${rawPreview.inserted} 个标题）`
                        : `已识别 ${rawPreview.section_count} 个章节（原文自带标题）`}
                      　·　{rawPreview.chars.toLocaleString()} 字符
                    </span>
                    <ol className="requirements-raw-outline">
                      {rawPreview.headings.slice(0, RAW_OUTLINE_PREVIEW_LIMIT).map((heading, index) => (
                        <li key={`${heading.level}-${heading.title}-${index}`} style={{ paddingLeft: (heading.level - 1) * RAW_OUTLINE_INDENT_STEP }}>
                          <span className="requirements-raw-outline-title">{heading.title}</span>
                          {heading.created && <Tag className="requirements-raw-outline-tag">自动</Tag>}
                        </li>
                      ))}
                    </ol>
                    {rawPreview.section_count > Math.min(rawPreview.headings.length, RAW_OUTLINE_PREVIEW_LIMIT) && (
                      <span className="requirements-raw-hint">
                        …等共 {rawPreview.section_count} 个章节，完整目录在「查看原文」中展开。
                      </span>
                    )}
                    {rawPreview.rules.length > 0 && (
                      <span className="requirements-raw-hint">
                        识别依据：{rawPreview.rules.map((rule) => OUTLINE_RULE_LABELS[rule] || rule).join('、')}
                      </span>
                    )}
                  </>
                )}
                {!rawPreviewLoading && rawPreview && rawPreview.truncated && (
                  <span className="requirements-raw-hint">
                    原文的章节过多，超出上限的部分保持原样、未整理为章节。
                  </span>
                )}
                {!rawPreviewLoading && rawPreview && rawPreview.section_count === 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    message="未能识别到章节结构"
                    description="原文里没有可用的编号，也没有独立成行的小标题，整篇会变成 0 章节：目录、章节定位、覆盖联动与批注都无法使用。请给每个章节加一行标题（如「一、登录」「1.1 手机号登录」），或用 ## / ### 标注。"
                  />
                )}
                {!rawPreviewLoading && rawPreviewFailed && (
                  <Alert
                    type="warning"
                    showIcon
                    message="未能获取原文整理预览"
                    description="请求失败（网络或服务异常）。保存时仍会按同一套规则自动整理章节，不影响落库结果。"
                  />
                )}
                {rawDraftTooLong && (
                  <span className="requirements-raw-hint">
                    原文较长（{rawDraft.length.toLocaleString()} 字符），保存时会自动整理章节，此处不再逐键预览。
                  </span>
                )}
              </div>
            }
          >
            <Input.TextArea
              rows={10}
              autoFocus={focusRawOnOpen}
              placeholder={'一、登录\n1.1 手机号登录\n支持手机号 + 验证码登录，验证码 5 分钟有效，连续 5 次失败锁定 10 分钟。\n\n二、订单\n…\n\n（粘贴 Markdown 也可以：## 登录 / ### 手机号登录）'}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* 需求点编辑 */}
      <Modal className="requirements-point-modal" title={editingPoint ? '编辑需求点' : '添加需求点'} open={pointOpen} onCancel={() => setPointOpen(false)} onOk={() => pointForm.submit()} destroyOnHidden styles={{ body: { maxHeight: 'calc(100dvh - 210px)', overflowY: 'auto' } }}>
        <Form form={pointForm} layout="vertical" onFinish={savePoint} style={{ marginTop: 16 }} initialValues={{ priority: 'P2' }}>
          <Form.Item name="title" label="需求点标题" rules={[{ required: true, message: '请输入标题' }]}>
            <Input placeholder="如：员工端支持手机号登录" />
          </Form.Item>
          <Form.Item name="description" label="需求描述"><Input.TextArea rows={4} placeholder="详细描述需求行为、规则与约束" /></Form.Item>
          <div style={{ display: 'flex', gap: 12 }}>
            <Form.Item name="priority" label="优先级" style={{ flex: 1 }}>
              <Select options={PRIORITY_OPTIONS.map((v) => ({ value: v, label: v }))} />
            </Form.Item>
            <Form.Item name="category" label="分类" style={{ flex: 1 }}>
              <Input placeholder="如：登录 / 订单" />
            </Form.Item>
            <Form.Item name="code" label="编号" style={{ flex: 1 }} tooltip="PRD 侧编号（如 REQ-08 / TP-001）；填写后用例导入时可按编号自动关联本需求点">
              <Input placeholder="如：TP-001" allowClear />
            </Form.Item>
          </div>
        </Form>
      </Modal>

      {/* 需求点详情抽屉 */}
      <RequirementPointDrawer
        open={commentOpen}
        point={commentPoint}
        cases={pointCases}
        comments={comments}
        commentText={commentText}
        commentSending={commentSending}
        testPoints={pointTestPoints}
        analysis={pointAnalysis}
        analysisLoading={pointAnalysisLoading}
        analysisSections={analysisSections}
        priorityColor={PRIORITY_COLOR}
        statusMap={STATUS_MAP}
        onClose={() => setCommentOpen(false)}
        onStatusChange={updateCommentPointStatus}
        onEdit={editCommentPoint}
        onDelete={deleteCommentPoint}
        onCommentTextChange={setCommentText}
        onSendComment={() => void sendComment()}
        onRunAnalysis={(force) => void runPointAnalysis(force)}
        polishAvailable={Boolean(current && !String(current.source_file || '').trim())}
        polish={pointPolish}
        polishLoading={pointPolishLoading}
        polishApplying={polishApplying}
        onRunPolish={(force) => void runPointPolish(force)}
        onApplyPolish={() => void applyPointPolish()}
        onDiscardPolish={discardPointPolish}
        onExtractTestPoints={extractPointTestPoints}
        onOpenCasePicker={() => { if (commentPoint) openCasePicker(commentPoint); }}
        onOpenRaw={() => {
          if (!commentPoint) return;
          openRawReader(commentPoint.id);
        }}
      />

      {/* 测试点工作台：提取 → 核对归属 → 保存 → 评审 → 生成用例 */}
      <TestPointWorkbenchDrawer
        open={workbenchOpen}
        docId={docId}
        docName={current?.name || ''}
        docEndpointId={current?.endpoint_id ?? null}
        docEndpointName={current?.endpoint_name ?? null}
        docRawContent={current?.raw_content || ''}
        points={points}
        scope={workbenchScope}
        caseTaskId={workbenchCaseTaskId}
        onCaseTaskHandled={() => setWorkbenchCaseTaskId(null)}
        onClose={closeWorkbench}
        onCasesImported={handleCasesImported}
      />

      {/* 需求点勾选 → 批量生成用例：跨需求点一次发起，结果复核后统一导入 */}
      <BatchCaseGenerationDrawer
        open={batchGenOpen}
        projectId={project?.id ?? null}
        pointIds={batchGenPointIds}
        pointTitleById={pointTitleById}
        taskId={batchGenTaskId}
        onTaskHandled={handleBatchTaskHandled}
        onClose={() => {
          setBatchGenOpen(false);
          setBatchGenPointIds([]);
          setBatchGenTaskId(null);
        }}
        onImported={() => {
          handleCasesImported();
          setSelectedPointIds([]);
        }}
      />

      {/* 从用例库关联已有用例：与 AI 生成用例并列的补齐路径 */}
      <RequirementCasePicker
        open={Boolean(casePickerPoint)}
        projectId={project?.id}
        point={casePickerPoint}
        targetIds={casePickerTargetIds}
        onClose={() => setCasePickerPoint(null)}
        onLinked={handleCasesLinked}
      />

      {/* 从原型生成需求文档：空态入口；落库后刷新列表并选中新文档 */}
      {project && (
        <ProtoDocDraftModal
          open={protoDraftOpen}
          projectId={project.id}
          onClose={() => setProtoDraftOpen(false)}
          onCreated={(id) => {
            setProtoDraftOpen(false);
            void loadDocs().then(() => setDocId(id));
          }}
        />
      )}

      {/* 文档级 AI 理解摘要：主题/术语/规则/边界，测试点提取与用例生成的统一理解口径 */}
      <DocSummaryDrawer
        open={summaryOpen}
        requirementId={docId}
        docName={current?.name || ''}
        onClose={() => {
          setSummaryOpen(false);
          if (docId) {
            readDocSummary(docId).then(({ data }) => {
              setDocSummaryStatus(data?.exists ? data.status : 'none');
            }).catch(() => undefined);
          }
        }}
      />

      {/* 导入质量体检：识别结论 + 证据 + 建议，点击定位到具体需求点 */}
      <RequirementQualityDrawer
        open={qualityOpen}
        docName={current?.name || ''}
        report={qualityReport}
        loading={qualityLoading}
        checkedAt={qualityCheckedAt}
        onClose={closeQuality}
        onLocate={locateQualityIssue}
        onOpenFixPlan={openFixPlan}
      />

      {/* 第 2 层：存量文档 AI 纠偏计划（构建 → 勾选 → 事务应用） */}
      <RequirementFixPlanDrawer
        open={fixPlanOpen}
        docId={docId}
        docName={current?.name || ''}
        onClose={closeFixPlan}
        onApplied={handleFixPlanApplied}
      />

      {/* 导入确认 */}
      <RequirementImportPreviewModal
        preview={importPreview}
        name={importName}
        saving={importSaving}
        structuring={structuring}
        structureTaskRunning={Boolean(structureTaskId)}
        onAiStructure={() => void aiStructureImport()}
        onCancelStructure={() => void cancelStructureTask()}
        canRestoreRule={structureApplied}
        onRestoreRule={restoreRulePoints}
        onClose={() => setImportPreview(null)}
        onConfirm={confirmImport}
        onNameChange={setImportName}
        onRowChange={setImportRow}
        onRemovePoint={(index) => setImportPreview((prev) => prev ? { ...prev, points: prev.points.filter((_point, itemIndex) => itemIndex !== index) } : prev)}
        onAddPoint={() => setImportPreview((prev) => prev ? { ...prev, points: [...prev.points, { title: '', description: '', category: '', priority: 'P2' }] } : prev)}
      />

      {/* 原文阅读器：目录 / 检索 / 覆盖联动。
          「补充原文」不关闭阅读器：编辑弹窗叠在其上，保存后 loadDocs 带着新原文回流，阅读器当场就有内容。
          「从需求点生成原文」同理：生成后原文就地回填 current，空态当场切换为可读正文。 */}
      <RequirementReader
        open={rawOpen}
        doc={current || null}
        points={points}
        focusPointId={rawFocusPointId}
        focusSectionId={rawFocusSectionId}
        focusAnnotationId={rawFocusAnnotationId}
        onClose={closeReader}
        onOpenPoint={openPointFromReader}
        onSupplyRaw={current ? supplyRawFromReader : undefined}
        onGenerateRaw={current && !current.raw_content && (current.point_count || 0) > 0 ? generateRawFromReader : undefined}
        generatingRaw={rawGenerating}
      />

      {/* 思维导图 */}
      <Modal
        title={`思维导图 · ${current?.name || ''}`}
        open={mapOpen}
        onCancel={() => setMapOpen(false)}
        footer={null}
        width="min(1320px, calc(100vw - 32px))"
        styles={{ body: { height: 'min(760px, calc(100vh - 132px))', minHeight: 480, padding: 0, overflow: 'hidden' } }}
      >
        {docId && <MindMap requirementId={docId} open={mapOpen} />}
      </Modal>

      {/* 原型画板：查看 + 与本文档章节绑定。章节列表复用阅读器的解析规则，保证绑定锚点与阅读器一致。
          工作台外壳：居中 + 近满幅吃掉视口留白；body 不另加内边距（content 12/16 已是唯一节奏，双层内边距白吃 32px）。 */}
      <Modal
        title={`原型画板 · ${current?.name || ''}`}
        open={protoOpen}
        onCancel={() => setProtoOpen(false)}
        footer={null}
        centered
        width="min(1560px, calc(100vw - 48px))"
        styles={{ body: { height: 'min(880px, calc(100vh - 132px))', minHeight: 520, overflow: 'hidden' } }}
        destroyOnClose
      >
        {project && current && (
          <PrototypeViewer
            projectId={project.id}
            requirement={{ id: current.id, sections: currentDocSections }}
            initialPrototypeId={protoInitialId}
            onChanged={() => void loadDocs()}
          />
        )}
      </Modal>

      {/* 业务场景：需求点有序串联 + 场景覆盖走查 */}
      <RequirementScenarioModal
        open={scenarioOpen}
        docId={docId}
        docName={current?.name || ''}
        docEndpointId={current?.endpoint_id ?? null}
        docEndpointName={current?.endpoint_name ?? null}
        points={points}
        onClose={closeScenario}
        onCasesImported={handleCasesImported}
      />
      {project && <AiCaseParseDrawer open={aiDrawerOpen} projectId={project.id} onClose={closeAiDrawer} getPageContext={getAiPageContext} />}
</>
  );
}
