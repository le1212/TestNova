/** 压测场景卡片：负载摘要、最近运行状态与运行/编辑/删除入口。 */
import { Button, Popconfirm, Tooltip } from 'antd';
import { CaretRightOutlined, DeleteOutlined, EditOutlined } from '@ant-design/icons';
import { formatDuration, RUN_STATUS_META } from '../lib/metrics';
import type { RunRow, Scenario } from '../model/types';

interface ScenarioOptions {
  vus?: number;
  duration?: string;
  stages?: Array<{ duration: string; target: number }>;
  thresholds?: Record<string, string[]>;
}

function readOptions(raw: string): ScenarioOptions {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function thresholdCount(options: ScenarioOptions): number {
  return Object.values(options.thresholds || {}).reduce(
    (count, rules) => count + (Array.isArray(rules) ? rules.length : 0),
    0,
  );
}

interface Props {
  scenario: Scenario;
  lastRun: RunRow | null;
  k6Available: boolean | null;
  onRun: (scenario: Scenario) => void;
  onEdit: (scenario: Scenario) => void;
  onRemove: (scenario: Scenario) => void;
}

export default function ScenarioCard({ scenario, lastRun, k6Available, onRun, onEdit, onRemove }: Props) {
  const options = readOptions(scenario.options_json);
  const stages = options.stages?.length ?? 0;
  const thresholds = thresholdCount(options);
  const running = lastRun?.status === 'running';
  const runDisabled = k6Available === false || running;

  return (
    <article className="perf-scenario-card">
      <div className="perf-scenario-card-head">
        <div className="perf-scenario-title" title={scenario.name}>{scenario.name}</div>
        {lastRun && (
          <span className={`perf-run-state perf-run-state-${lastRun.status}`}>
            <i />{RUN_STATUS_META[lastRun.status].label}
          </span>
        )}
      </div>
      {scenario.description && <p className="perf-scenario-desc">{scenario.description}</p>}
      <div className="perf-scenario-chips">
        {stages > 0 ? (
          <span className="perf-chip">{stages} 段加压</span>
        ) : (
          <>
            {options.vus ? <span className="perf-chip">{options.vus} VUs</span> : null}
            {options.duration ? <span className="perf-chip">{options.duration}</span> : null}
            {!options.vus && !options.duration && <span className="perf-chip perf-chip-warn">未设置压力</span>}
          </>
        )}
        <span className={`perf-chip${thresholds ? '' : ' perf-chip-warn'}`}>
          {thresholds ? `${thresholds} 条阈值` : '未设阈值'}
        </span>
      </div>
      <div className="perf-scenario-foot">
        <span className="perf-scenario-last">
          {lastRun
            ? `最近运行 ${String(lastRun.created_at).slice(5, 16)} · ${formatDuration(lastRun.duration_ms)}`
            : '尚未运行'}
        </span>
        <div className="perf-scenario-actions">
          <Tooltip title={k6Available === false ? 'k6 未安装，无法运行' : running ? '该场景正在运行' : '运行压测'}>
            <Button
              type="primary" size="small" icon={<CaretRightOutlined />}
              disabled={runDisabled} onClick={() => onRun(scenario)}
            >
              {running ? '运行中' : '运行'}
            </Button>
          </Tooltip>
          <Tooltip title="编辑场景">
            <Button type="text" size="small" icon={<EditOutlined />} aria-label="编辑场景" onClick={() => onEdit(scenario)} />
          </Tooltip>
          <Popconfirm title={`删除场景「${scenario.name}」？`} onConfirm={() => onRemove(scenario)}>
            <Tooltip title="删除场景">
              <Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label="删除场景" />
            </Tooltip>
          </Popconfirm>
        </div>
      </div>
    </article>
  );
}
