/**
 * 测试点工作台（抽屉）：把「提取 → 核对归属 → 保存 → 评审 → 生成用例 → 导入」收进一条流水线。
 * 作用域（未覆盖 / 无测试点 / 全部 / 表格勾选 / 指定需求点）是显式的，不再靠按钮文案暗示。
 */
import { memo } from 'react';
import { Alert, App as AntApp, Button, Checkbox, Drawer, Select, Spin, Steps, Tag, Tooltip } from 'antd';
import { AuditOutlined, PictureOutlined, PlusOutlined, RobotOutlined, SaveOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, VirtualList } from '../../../shared/ui';
import { useWorkbenchData } from '../model/useWorkbenchData';
import { useWorkbenchExtraction } from '../model/useWorkbenchExtraction';
import { useWorkbenchSave } from '../model/useWorkbenchSave';
import { useWorkbenchGenerate } from '../model/useWorkbenchGenerate';
import { useWorkbenchList } from '../model/useWorkbenchList';
import { PIPELINE_STEPS, TEST_POINT_ROW_ESTIMATE, type TestPointWorkbenchDrawerProps } from '../model/workbenchShared';

import { CasePrecheckModal } from '../../requirement-case-generation';
import { CoverageAuditModal } from '../../requirement-coverage-audit';
import { GeneratedCaseReview } from '../../requirement-case-generation';
import '../../../styles/test-point-design.css';

function TestPointWorkbenchDrawer(props: TestPointWorkbenchDrawerProps) {
  const data = useWorkbenchData(props);
  const extraction = useWorkbenchExtraction(data);
  data.startTaskPollingRef.current = extraction.startTaskPolling;
  data.stopTaskPollingRef.current = extraction.stopTaskPolling;
  data.mergeTaskPointsRef.current = extraction.mergeTaskPoints;
  data.mergeProtoPointsRef.current = extraction.mergeProtoPoints;
  const save = useWorkbenchSave(data, extraction);
  const generate = useWorkbenchGenerate(data, extraction, save);
  const list = useWorkbenchList(data, extraction, save, generate);
  const view = { ...props, ...data, ...extraction, ...save, ...generate, ...list };


  const {
    open,
    docId,
    docName,
    points,
    onClose,
    tpList,
    tpLoading,
    tpExtracting,
    protoExtracting,
    tpSaving,
    dirty,
    reviewInfo,
    tpReviewing,
    auditOpen,
    setAuditOpen,
    genCases,
    setGenCases,
    modules,
    genSelected,
    setGenSelected,
    genCoveragePointIds,
    genTestPointCoverage,
    genCoverageCases,
    genRetrying,
    genStage,
    genLoading,
    genImporting,
    genTaskId,
    genTaskResultId,
    genProgress,
    precheck,
    setPrecheck,
    selected,
    scopeType,
    listScroller,
    setListScroller,
    showWholeDoc,
    listRef,
    genTestPointUncovered,
    scopePoint,
    scopedPointId,
    scopePointIds,
    scopeOptions,
    subsetIds,
    protoBoardCount,
    project,
    message,
    tpTaskId,
    tpProgress,
    extractionFailures,
    protoTaskId,
    extractTestPoints,
    cancelExtractionTask,
    protoExtract,
    cancelProtoExtractionTask,
    persistTestPoints,
    reviewTestPoints,
    cancelGenTask,
    generateCases,
    generateCasesForPoint,
    retryUncoveredGen,
    useExistingCases,
    importGenCases,
    addManualTestPoint,
    changeScopeType,
    toggleWholeDoc,
    handleClose,
    validCount,
    listItems,
    listItemKey,
    renderListItem,
    unlinkedCount,
    pointTitleById,
    review,
    step,
  } = view;

  return (
    <Drawer
      className="requirements-workbench-drawer"
      title={(
        <div className="tpw-title">
          <span>测试点工作台</span>
          <span className="tpw-title-doc">{docName}</span>
        </div>
      )}
      open={open}
      onClose={handleClose}
      width="min(1120px, calc(100vw - 32px))"
      destroyOnHidden
      extra={(
        <span className="tpw-status">
          已整理 <b>{validCount}</b> 个测试点
          {dirty ? <Tag color="orange">未保存</Tag> : tpList.length ? <Tag color="green">已保存</Tag> : null}
        </span>
      )}
    >
      <div className="tpw-scope">
        <span className="tpw-scope-label">提取范围</span>
        <Select
          size="small"
          className="tpw-scope-select"
          value={scopeType}
          onChange={changeScopeType}
          options={scopeOptions}
        />
        <span className="tpw-scope-hint">
          {scopedPointId != null
            ? `仅管理「${scopePoint?.title || '当前需求点'}」的测试点 · 提取结果自动归属到该需求点`
            : `命中 ${scopePointIds.length} 个需求点 · 提取结果自动归属到对应需求点，生成用例时建立追溯关联${subsetIds && !showWholeDoc ? ' · 列表仅显示范围内的测试点' : ''}`}
        </span>
        {subsetIds && (
          <Checkbox
            className="tpw-scope-whole"
            checked={showWholeDoc}
            onChange={(e) => toggleWholeDoc(e.target.checked)}
          >
            显示整份文档
          </Checkbox>
        )}
      </div>

      {/* 完成态由 current 越出步骤数表达（rc-steps 对 stepNumber < current 一律判 finish），无需额外传 status */}
      <Steps
        size="small"
        className="tpw-steps"
        current={step}
        items={PIPELINE_STEPS}
      />

      <div className="tpw-actions">
        {tpTaskId ? (
          <>
            <Button size="small" type="primary" ghost icon={<RobotOutlined />} loading>
              后台提取中…{tpProgress?.total ? ` ${Math.min(tpProgress.done, tpProgress.total)}/${tpProgress.total}` : ''}
            </Button>
            <Button size="small" danger onClick={() => void cancelExtractionTask()}>取消任务</Button>
          </>
        ) : protoTaskId ? (
          <>
            <Button size="small" type="primary" ghost icon={<PictureOutlined />} loading>原型提取中…</Button>
            <Button size="small" danger onClick={() => void cancelProtoExtractionTask()}>取消任务</Button>
          </>
        ) : (
          <>
            <Button size="small" type="primary" ghost icon={<RobotOutlined />} loading={tpExtracting} onClick={extractTestPoints}>
              AI 提取测试点
            </Button>
            <Tooltip title={protoBoardCount ? `从 ${protoBoardCount} 个已绑定画板 + 章节原文联合提取；结果未归类，需人工核对归属` : '该文档还没有可用画板绑定：先在「原型」面板把画板绑定到章节'}>
              <Button size="small" icon={<PictureOutlined />} loading={protoExtracting} onClick={() => void protoExtract()} disabled={!protoBoardCount}>
                从原型提取
              </Button>
            </Tooltip>
          </>
        )}
        <Button size="small" icon={<PlusOutlined />} onClick={() => addManualTestPoint()} disabled={!docId}>手动补充</Button>
        <span className="tpw-actions-spacer" />
        <Button size="small" icon={<SaveOutlined />} loading={tpSaving} onClick={() => void persistTestPoints()} disabled={!tpList.length}>
          保存测试点
        </Button>
        <Button size="small" icon={<RobotOutlined />} loading={tpReviewing} onClick={reviewTestPoints} disabled={!validCount}>AI 评审</Button>
        <Tooltip title="把需求原文逐段与已保存测试点对账，列出没有任何测试点认领的原文片段">
          <Button size="small" icon={<AuditOutlined />} onClick={() => setAuditOpen(true)} disabled={!docId}>覆盖对账</Button>
        </Tooltip>
        {genTaskId ? (
          <>
            <Button size="small" type="primary" ghost loading>
              生成中{genProgress?.total ? ` ${genProgress.done}/${genProgress.total} 批` : '…'}{genProgress?.cases ? `（已生成 ${genProgress.cases} 条）` : ''}
            </Button>
            <Button size="small" danger onClick={() => void cancelGenTask()}>取消生成</Button>
          </>
        ) : (
          <Button size="small" type="primary" loading={genLoading} onClick={() => generateCases()} disabled={!validCount}>
            生成用例{selected.size ? `（选 ${selected.size}）` : ''}
          </Button>
        )}
      </div>

      {extractionFailures.length > 0 && (
        <Alert
          type="warning"
          showIcon
          className="tpw-alert"
          message={`${extractionFailures.length} 个需求点未完整覆盖（已保留可用结果）`}
          description={(
            <div className="requirements-wb-coverage-gap">
              <span>
                {extractionFailures.slice(0, 3).join('；')}
                {extractionFailures.length > 3 ? `；等 ${extractionFailures.length} 个` : ''}
              </span>
              <Button size="small" icon={<RobotOutlined />} loading={tpExtracting} onClick={extractTestPoints}>重新提取当前范围</Button>
            </div>
          )}
        />
      )}

      {unlinkedCount > 0 && (
        <Alert
          type="warning"
          showIcon
          className="tpw-alert"
          message={`${unlinkedCount} 个测试点还没有归属需求点，会导致生成用例无法建立追溯关联`}
        />
      )}

      {genTestPointCoverage && genTestPointCoverage.length > 0 && (
        <Alert
          type={genTestPointUncovered.length ? 'warning' : 'success'}
          showIcon
          className="tpw-alert"
          message={`测试点覆盖 ${genTestPointCoverage.length - genTestPointUncovered.length}/${genTestPointCoverage.length}${genTestPointUncovered.length ? `，${genTestPointUncovered.length} 个测试点没有生成用例` : '，每个测试点都已有用例'}`}
          description={genTestPointUncovered.length ? (
            <div className="requirements-wb-coverage-gap">
              <span>
                未覆盖：{genTestPointUncovered.slice(0, 3).map((item) => item.title).join('、')}
                {genTestPointUncovered.length > 3 ? ` 等 ${genTestPointUncovered.length} 个` : ''}
              </span>
              {genTaskResultId && (
                <Button
                  size="small"
                  icon={<RobotOutlined />}
                  loading={genRetrying}
                  onClick={() => retryUncoveredGen(
                    [...new Set(genTestPointUncovered.map((item) => item.requirement_point_id).filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0))],
                    genTestPointUncovered.map((item) => item.index)
                  )}
                >
                  补生成未覆盖测试点（{genTestPointUncovered.length}）
                </Button>
              )}
            </div>
          ) : undefined}
        />
      )}

      {genStage.phase === 'failed' && (
        <Alert
          type="error"
          showIcon
          className="tpw-alert"
          message="用例生成未完成"
          description={<div>
            <div>失败原因：{genStage.reason}</div>
            <div>可点击上方「重新生成」重试；若反复失败，请检查 AI 配置或缩小生成范围。</div>
          </div>}
        />
      )}

      {genStage.phase === 'settled' && (
        <Alert
          type="success"
          showIcon
          className="tpw-alert"
          message={genStage.outcome.reused
            ? `该需求点已有 ${genStage.outcome.reused} 条关联用例，本次未重复生成`
            : `已导入 ${genStage.outcome.inserted} 条用例，其中 ${genStage.outcome.linked} 条已关联需求点`}
          description="本轮流程已结束：可继续提取下一批测试点，或关闭工作台回到需求点。"
        />
      )}

      <div className="tpw-body" ref={setListScroller}>
        {tpLoading ? (
          <div className="tpw-loading"><Spin /></div>
        ) : tpList.length > 0 ? (
          listScroller ? (
            <VirtualList
              ref={listRef}
              className="requirements-wb-groups"
              items={listItems}
              itemKey={listItemKey}
              estimateHeight={TEST_POINT_ROW_ESTIMATE}
              overscan={6}
              scrollParent={listScroller}
              renderItem={renderListItem}
            />
          ) : null
        ) : (
          <div className="tpw-empty">
            <GrokBall emotion={GROK_EMOTION.happy} size={96} label="开心的 AI 小球" gaze />
            <p>还没有测试点。</p>
            <p className="tpw-empty-hint">
              {scopedPointId != null
                ? `点击「AI 提取测试点」为当前需求点提取，结果会自动归属到「${scopePoint?.title || '该需求点'}」并显示在展开行里。`
                : subsetIds && !showWholeDoc
                  ? `当前范围的 ${scopePointIds.length} 个需求点还没有测试点：点击「AI 提取测试点」开始提取，或勾选「显示整份文档」查看其他需求点已保存的测试点。`
                  : '选择上方「提取范围」后点击「AI 提取测试点」，或「手动补充」逐条录入。'}
            </p>
          </div>
        )}

        {review && (
          <div className="requirements-wb-review">
            <div className="requirements-wb-review-head">
              <b>AI 评审结果</b>
              <Tag color={review.coverage_rate === '高' ? 'green' : review.coverage_rate === '中' ? 'orange' : 'red'}>覆盖完整度：{review.coverage_rate}</Tag>
              {reviewInfo?.stale && <Tag color="orange">需求或测试点已变化，建议重新评审</Tag>}
              {reviewInfo?.updated_at && <span className="requirements-wb-review-time">评审于 {reviewInfo.updated_at.slice(0, 16)}</span>}
            </div>
            {review.strengths?.length > 0 && <div><b className="is-good">做得好的：</b>{review.strengths.map((s, i) => <div key={i}>· {s}</div>)}</div>}
            {review.gaps?.length > 0 && <div className="requirements-wb-review-line"><b className="is-bad">遗漏/覆盖不足：</b>{review.gaps.map((s, i) => <div key={i}>· {s}</div>)}</div>}
            {review.suggestions?.length > 0 && <div className="requirements-wb-review-line"><b>改进建议：</b>{review.suggestions.map((s, i) => <div key={i}>· {s}</div>)}</div>}
          </div>
        )}

        {genCases.length > 0 && (
          <GeneratedCaseReview
            cases={genCases}
            coverageCases={genCoverageCases}
            pointTitleById={pointTitleById}
            scopePointIds={genCoveragePointIds}
            selected={genSelected}
            onSelectedChange={setGenSelected}
            onChange={setGenCases}
            importing={genImporting}
            onImport={() => void importGenCases()}
            onRetryUncovered={genTaskResultId ? retryUncoveredGen : undefined}
            retrying={genRetrying}
            resetKey={genTaskResultId}
            modules={modules}
          />
        )}
      </div>
      <CasePrecheckModal
        precheck={precheck}
        onUseExisting={useExistingCases}
        onRegenerate={() => {
          setPrecheck(null);
          generateCases(true);
        }}
        onCancel={() => setPrecheck(null)}
      />
      <CoverageAuditModal
        open={auditOpen}
        requirementId={docId}
        docName={docName}
        projectId={project?.id ?? null}
        requirementPoints={points}
        onClose={() => setAuditOpen(false)}
        onAddTestPoint={(prefill) => {
          addManualTestPoint(prefill);
          setAuditOpen(false);
          message.info('已把原文带入手动补充，请核对字段后点击「保存测试点」');
        }}
        onGenerateCasesForPoint={(pointId, pointTitle) => {
          setAuditOpen(false);
          generateCasesForPoint(pointId, pointTitle);
        }}
      />
    </Drawer>
  );
}

export default memo(TestPointWorkbenchDrawer);
