/** 业务场景工作台：场景表单、预检、批量生成与用例预览弹窗。 */
import { Alert, Button, Form, Input, Modal, Progress, Radio, Select } from 'antd';
import type { FormInstance } from 'antd';
import type { CasePrecheck, GeneratedCase, RequirementScenario, ScenarioE2eBatchTask } from '../../../entities/requirement';
import { CasePrecheckModal } from '../../requirement-case-generation';
import { CaseExpectedText } from '../../../entities/case';
import { BATCH_SCENARIOS_PER_MINUTE, KIND_OPTIONS } from '../config/scenarioKinds';

export function ScenarioDialogs(props: {
  form: FormInstance<any>;
  formOpen: boolean;
  editingScenario: RequirementScenario | null;
  setFormOpen: (_open: boolean) => void;
  onSubmitScenario: (_values: any) => Promise<void> | void;
  precheck: CasePrecheck | null;
  setPrecheck: (_value: CasePrecheck | null) => void;
  selected: RequirementScenario | null;
  generateCases: (_scenario: RequirementScenario, _force?: boolean, _mode?: 'e2e' | 'point') => Promise<void> | void;
  onUseExistingCases: () => void;
  batchOpen: boolean;
  setBatchOpen: (_open: boolean) => void;
  batchTask: ScenarioE2eBatchTask | null;
  batchCancelling: boolean;
  cancelBatch: () => Promise<void> | void;
  batchStarting: boolean;
  batchTargets: RequirementScenario[];
  startBatch: () => Promise<void> | void;
  batchScope: 'main' | 'all';
  setBatchScope: (_scope: 'main' | 'all') => void;
  e2eMainUncovered: RequirementScenario[];
  e2eUncovered: RequirementScenario[];
  previewCase: GeneratedCase | null;
  setPreviewCase: (_value: GeneratedCase | null) => void;
}) {
  const {
    form, formOpen, editingScenario, setFormOpen, onSubmitScenario, precheck, setPrecheck, selected,
    generateCases, onUseExistingCases, batchOpen, setBatchOpen, batchTask, batchCancelling, cancelBatch,
    batchStarting, batchTargets, startBatch, batchScope, setBatchScope, e2eMainUncovered, e2eUncovered,
    previewCase, setPreviewCase,
  } = props;

  return (
    <>
      <Modal
        title={editingScenario ? '编辑业务场景' : '新建业务场景'}
        open={formOpen}
        onCancel={() => setFormOpen(false)}
        onOk={() => form.submit()}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={onSubmitScenario} style={{ marginTop: 16 }}>
          <Form.Item name="name" label="场景名称" rules={[{ required: true, message: '请输入场景名称' }]}>
            <Input placeholder="如：顾客到店消费主流程" />
          </Form.Item>
          <Form.Item name="kind" label="场景类型" rules={[{ required: true, message: '请选择场景类型' }]}>
            <Select options={KIND_OPTIONS} />
          </Form.Item>
          <Form.Item name="description" label="场景说明">
            <Input.TextArea rows={3} placeholder="触发条件、业务价值或关键约束" />
          </Form.Item>
        </Form>
      </Modal>
      <CasePrecheckModal
        precheck={precheck}
        onUseExisting={onUseExistingCases}
        onRegenerate={() => {
          const mode = precheck?.mode || 'point';
          setPrecheck(null);
          if (selected) void generateCases(selected, true, mode);
        }}
        onCancel={() => setPrecheck(null)}
      />
      <Modal
        title="批量生成场景 E2E 用例"
        open={batchOpen}
        onCancel={() => setBatchOpen(false)}
        width={560}
        destroyOnHidden
        footer={batchTask?.status === 'running' ? [
          <Button key="cancel" danger loading={batchCancelling} onClick={cancelBatch}>取消任务</Button>,
          <Button key="close" type="primary" onClick={() => setBatchOpen(false)}>后台继续</Button>,
        ] : [
          <Button key="close" onClick={() => setBatchOpen(false)}>取消</Button>,
          <Button
            key="start"
            type="primary"
            loading={batchStarting}
            disabled={!batchTargets.length}
            onClick={() => startBatch()}
          >
            {batchTask?.status === 'failed' ? '重新开始' : `开始生成（${batchTargets.length} 个）`}
          </Button>,
        ]}
      >
        {batchTask?.status === 'running' ? (
          <div className="scenario-batch-progress">
            <Progress
              percent={batchTask.progress.total ? Math.round((batchTask.progress.done / batchTask.progress.total) * 100) : 0}
              status="active"
            />
            <div className="scenario-batch-progress-meta">
              已完成 {batchTask.progress.done}/{batchTask.progress.total} 个场景 · 生成 {batchTask.progress.cases} 条 · 失败 {batchTask.progress.failed} 个
            </div>
            <p className="scenario-batch-hint">任务在后台执行，可以关闭窗口；完成后回到工作台核对导入。</p>
          </div>
        ) : batchTask?.status === 'failed' ? (
          <div className="scenario-batch-failed">
            <Alert type="error" showIcon message="批量生成失败" description={batchTask.error || '请重试'} />
            {batchTask.failures.length > 0 && (
              <ul className="scenario-batch-failure-list">
                {batchTask.failures.slice(0, 5).map((failure) => (
                  <li key={failure.scenario_id}>{failure.scenario_name}：{failure.error}</li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="scenario-batch-scope">
            <p className="scenario-batch-hint">
              E2E 用例较长、成本较高，建议优先覆盖主流程；异常流和细节继续用点级用例。
            </p>
            <Radio.Group className="scenario-batch-radio" value={batchScope} onChange={(event) => setBatchScope(event.target.value)}>
              <Radio value="main">仅主流程（推荐）· {e2eMainUncovered.length} 个场景</Radio>
              <Radio value="all">全部未覆盖场景 · {e2eUncovered.length} 个场景（含备选/异常）</Radio>
            </Radio.Group>
            <p className="scenario-batch-estimate">
              并发 3 个场景，预计约 {Math.max(1, Math.ceil(batchTargets.length / BATCH_SCENARIOS_PER_MINUTE))} 分钟。
            </p>
            {!batchTargets.length && (
              <Alert type="info" showIcon message="当前没有可批量生成的场景（需未覆盖 E2E 且已挂需求点）" />
            )}
          </div>
        )}
      </Modal>
      <Modal
        title={previewCase?.title || '用例详情'}
        open={Boolean(previewCase)}
        onCancel={() => setPreviewCase(null)}
        footer={null}
        width={720}
        styles={{ body: { maxHeight: 'min(620px, calc(100vh - 220px))', overflowY: 'auto' } }}
        destroyOnHidden
      >
        {previewCase && (
          <div className="scenario-gen-preview">
            <h5>前置条件</h5>
            <div className="scenario-gen-preview-text">{previewCase.precondition || '—'}</div>
            <h5>步骤</h5>
            <ol className="scenario-gen-preview-steps">
              {(Array.isArray(previewCase.steps) ? previewCase.steps : []).map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
            <h5>预期结果</h5>
            <div className="scenario-gen-preview-text"><CaseExpectedText value={previewCase.expected || '—'} steps={previewCase.steps} /></div>
          </div>
        )}
      </Modal>
    </>
  );
}
