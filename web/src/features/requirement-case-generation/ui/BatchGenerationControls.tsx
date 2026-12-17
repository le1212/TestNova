/** 批量生成控制区：范围提示、风格/模板/条数预算与开始生成。 */
import { Alert, Button, InputNumber, Select } from 'antd';
import { RobotOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { SettledOutcome } from '../model/types';

interface Props {
  scopePointIds: number[];
  selectedPointIds: number[];
  requirementCount: number;
  cases: unknown[];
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
}

export default function BatchGenerationControls({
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
}: Props) {
  return (
    <>
        <Alert
          type="info"
          showIcon
          message={`已选 ${scopePointIds.length || selectedPointIds.length} 个需求点${requirementCount ? `，涉及 ${requirementCount} 个需求文档` : ''}`}
          description="按需求点已保存的测试点生成；没有测试点的需求点会用需求点标题和描述兜底。生成结果先进入复核，勾选后才导入用例库。"
        />

        {!cases.length && !runningTaskId && !settled && (
          <div className="requirements-batch-gen-controls">
            <label>
              <span>生成风格</span>
              <Select
                value={style}
                options={[{ value: '详细', label: '详细' }, { value: '简短', label: '简短' }]}
                onChange={onStyleChange}
              />
            </label>
            <label>
              <span>模板</span>
              <Select
                allowClear
                value={templateId}
                placeholder="系统默认"
                options={templates.map((t) => ({ value: t.id, label: t.name }))}
                onChange={onTemplateChange}
              />
            </label>
            <label>
              <span>条数预算</span>
              <InputNumber
                min={1}
                max={2000}
                value={count}
                placeholder="自动（按设计方法生成，约每点 2 条预算）"
                onChange={onCountChange}
              />
            </label>
            <span className="requirements-batch-gen-spacer" />
            <Button
              type="primary"
              icon={<RobotOutlined />}
              loading={starting}
              disabled={!selectedPointIds.length}
              onClick={() => onStart(false)}
            >
              开始生成
            </Button>
          </div>
        )}

        {!cases.length && !runningTaskId && !settled && (
          <div className="requirements-batch-gen-hint">
            条数只是生成预算，覆盖是否完整以测试点的设计方法（等价类/边界/规则/状态）为准，简单点可以只生成 1 条。
          </div>
        )}

    </>
  );
}
