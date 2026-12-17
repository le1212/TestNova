/** 业务场景工作台：左侧场景列表与 AI 提取/批量生成入口。 */
import { Button, Empty, Progress, Spin, Tag, Tooltip } from 'antd';
import { PlusOutlined, RobotOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { VirtualList } from '../../../shared/ui';
import type { RequirementScenario, ScenarioE2eBatchTask, ScenarioExtractionTask } from '../../../entities/requirement';
import { KIND_META, SCENARIO_ITEM_ESTIMATE } from '../config/scenarioKinds';


function E2eTag({ scenario }: { scenario: RequirementScenario }) {
  if (!scenario.linked_count && !scenario.e2e_covered) {
    return <Tag className="requirements-coverage-tag is-unlinked">未挂需求点</Tag>;
  }
  return (
    <Tag className={`requirements-coverage-tag${scenario.e2e_covered ? ' is-covered' : ' is-uncovered'}`}>
      {scenario.e2e_covered ? 'E2E 已覆盖' : 'E2E 未覆盖'}
    </Tag>
  );
}

export function ScenarioListPane(props: {
  scenarios: RequirementScenario[];
  loading: boolean;
  docId: number | null;
  selectedId: number | null;
  draftsEmpty: boolean;
  extractTask: ScenarioExtractionTask | null;
  extractStarting: boolean;
  extractCancelling: boolean;
  batchTask: ScenarioE2eBatchTask | null;
  batchStarting: boolean;
  onOpenCreate: () => void;
  onStartExtract: () => Promise<void> | void;
  onCancelExtract: () => Promise<void> | void;
  onOpenBatch: () => Promise<void> | void;
  onSelect: (_id: number) => void;
  onClearDrafts: () => void;
}) {
  const {
    scenarios, loading, docId, selectedId, draftsEmpty, extractTask, extractStarting, extractCancelling,
    batchTask, batchStarting, onOpenCreate, onStartExtract, onCancelExtract, onOpenBatch, onSelect, onClearDrafts,
  } = props;

  return (
    <aside className="scenario-list-pane">
      <div className="scenario-list-head">
        <span>业务场景</span>
        <span className="scenario-list-count">{scenarios.length}</span>
      </div>
      <div className="scenario-list-actions">
        <Button size="small" type="primary" ghost icon={<PlusOutlined />} onClick={onOpenCreate} disabled={!docId}>新建场景</Button>
        <Tooltip title="AI 读取需求文档，梳理主流程 / 备选流 / 异常流场景链（后台执行，可关闭窗口稍后回来查看）">
          <Button size="small" icon={<RobotOutlined />} loading={extractStarting || extractTask?.status === 'running'} onClick={onStartExtract} disabled={!docId}>AI 提取场景</Button>
        </Tooltip>
        {extractTask?.status === 'running' && (
          <div className="scenario-extract-progress">
            <Progress
              percent={extractTask.progress.total ? Math.round((extractTask.progress.done / extractTask.progress.total) * 100) : 0}
              size="small"
              showInfo={false}
            />
            <span className="scenario-extract-progress-text">
              {extractTask.progress.total ? `${extractTask.progress.done}/${extractTask.progress.total} 段` : '准备中'}
            </span>
            <Button size="small" type="text" danger loading={extractCancelling} onClick={onCancelExtract}>取消</Button>
          </div>
        )}
        <Button
          className="scenario-batch-button"
          size="small"
          icon={<ThunderboltOutlined />}
          loading={batchTask?.status === 'running' || batchStarting}
          onClick={onOpenBatch}
          disabled={!docId}
        >
          {batchTask?.status === 'running'
            ? `批量生成中 ${batchTask.progress.done}/${batchTask.progress.total}`
            : '批量生成 E2E'}
        </Button>
      </div>
      {loading ? (
        <div className="scenario-list-body">
          <div className="scenario-list-loading"><Spin /></div>
        </div>
      ) : (
        <VirtualList
          className="scenario-list-body"
          items={scenarios}
          itemKey={(scenario) => scenario.id}
          estimateHeight={SCENARIO_ITEM_ESTIMATE}
          overscan={6}
          empty={<Empty description="还没有业务场景" className="scenario-list-empty" />}
          renderItem={(scenario) => (
            <button
              type="button"
              className={`scenario-list-item${scenario.id === selectedId && draftsEmpty ? ' is-selected' : ''}`}
              onClick={() => { onSelect(scenario.id); onClearDrafts(); }}
            >
              <span className="scenario-list-item-name">{scenario.name}</span>
              <span className="scenario-list-item-meta">
                <Tag className="scenario-kind-tag" color={KIND_META[scenario.kind].color}>{KIND_META[scenario.kind].label}</Tag>
                <E2eTag scenario={scenario} />
                <span className="scenario-list-item-count">{scenario.item_count} 个步骤 · 已挂 {scenario.linked_count} 个需求点</span>
              </span>
            </button>
          )}
        />
      )}
    </aside>
  );
}
