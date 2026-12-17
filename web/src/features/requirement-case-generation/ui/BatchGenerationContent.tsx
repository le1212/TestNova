/** 批量生成抽屉内容：控制区、状态区、复核列表与预检弹窗的组合（状态由页面持有）。 */
import { App as AntApp } from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import GeneratedCaseReview from './GeneratedCaseReview';
import { CasePrecheckModal } from './CasePrecheckModal';
import BatchGenerationControls from './BatchGenerationControls';
import BatchGenerationStatus from './BatchGenerationStatus';
import type { CasePrecheck, GeneratedCase } from '../../../entities/requirement';
import type { SettledOutcome } from '../model/types';

interface Props {
  scopePointIds: number[];
  selectedPointIds: number[];
  requirementCount: number;
  cases: GeneratedCase[];
  runningTaskId: number | null;
  settled: SettledOutcome | null;
  style: '详细' | '简短';
  onStyleChange: (value: '详细' | '简短') => void;
  templateId: string | null;
  onTemplateChange: (value: string | null) => void;
  templates: Array<{ id: string; name: string }>;
  count: number | null;
  onCountChange: (value: number | null) => void;
  starting: boolean;
  onStart: (_force: boolean) => void;
  progress: { done: number; total: number; cases?: number };
  onCancel: () => void;
  fallbackPointCount: number;
  failures: string[];
  testPointCoverage?: Array<{ title: string; index: number; requirement_point_id?: number | null }> | null;
  testPointUncovered: Array<{ title: string; index: number; requirement_point_id?: number | null }>;
  resultTaskId: number | null;
  retrying: boolean;
  onRetryUncovered: (_ids: number[], _indexes?: number[]) => void;
  generatedCases: GeneratedCase[];
  reviewPointTitles: Map<number, string>;
  selected: Set<number>;
  onSelectedChange: (_selected: Set<number>) => void;
  onCasesChange: (_cases: GeneratedCase[]) => void;
  importing: boolean;
  onImport: () => void;
  modules: any;
  precheck: CasePrecheck | null;
  onPrecheckChange: (_precheck: CasePrecheck | null) => void;
  onSettledChange: (_settled: SettledOutcome | null) => void;
  onImported: () => void;
}

export default function BatchGenerationContent({
  scopePointIds,
  selectedPointIds,
  requirementCount,
  cases,
  runningTaskId,
  settled,
  style,
  onStyleChange,
  templateId,
  onTemplateChange,
  templates,
  count,
  onCountChange,
  starting,
  onStart,
  progress,
  onCancel,
  fallbackPointCount,
  failures,
  testPointCoverage,
  testPointUncovered,
  resultTaskId,
  retrying,
  onRetryUncovered,
  generatedCases,
  reviewPointTitles,
  selected,
  onSelectedChange,
  onCasesChange,
  importing,
  onImport,
  modules,
  precheck,
  onPrecheckChange,
  onSettledChange,
  onImported,
}: Props) {
  const { message } = AntApp.useApp();
  return (
    <>
      <div className="requirements-batch-gen">
        <BatchGenerationControls
          scopePointIds={scopePointIds}
          selectedPointIds={selectedPointIds}
          requirementCount={requirementCount}
          cases={cases}
          runningTaskId={runningTaskId}
          settled={settled}
          style={style}
          onStyleChange={onStyleChange}
          templateId={templateId}
          onTemplateChange={onTemplateChange}
          templates={templates}
          count={count}
          onCountChange={onCountChange}
          starting={starting}
          onStart={onStart}
        />
           <BatchGenerationStatus
          runningTaskId={runningTaskId}
          progress={progress}
          onCancel={onCancel}
          fallbackPointCount={fallbackPointCount}
          failures={failures}
          settled={settled}
          testPointCoverage={testPointCoverage}
          testPointUncovered={testPointUncovered}
          resultTaskId={resultTaskId}
          retrying={retrying}
          onRetryUncovered={onRetryUncovered}
          starting={starting}
          cases={cases}
        />
        {cases.length > 0 && (
          <GeneratedCaseReview
            cases={cases}
            coverageCases={generatedCases}
            pointTitleById={reviewPointTitles}
            scopePointIds={scopePointIds}
            selected={selected}
            onSelectedChange={onSelectedChange}
            onChange={onCasesChange}
            importing={importing}
            onImport={() => onImport()}
            onRetryUncovered={resultTaskId ? onRetryUncovered : undefined}
            retrying={retrying}
            resetKey={resultTaskId}
            modules={modules}
          />
        )}

        {!cases.length && !runningTaskId && !settled && (
          <div className="requirements-batch-gen-empty">
            <ThunderboltOutlined />
            <p>生成任务在后台执行，可关闭抽屉继续工作；完成后会收到站内通知。</p>
          </div>
        )}
      </div>

      <CasePrecheckModal
        precheck={precheck}
        onUseExisting={() => {
          const total = precheck?.total_cases ?? 0;
          onPrecheckChange(null);
          message.success(`所选需求点已有 ${total} 条关联用例，本次未重复生成`);
          onSettledChange({ inserted: 0, linked: 0, reused: total });
          onImported();
        }}
        onRegenerate={() => {
          onPrecheckChange(null);
          onStart(true);
        }}
        onCancel={() => onPrecheckChange(null)}
      />

    </>
  );
}
