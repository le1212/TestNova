/** 单个执行轮次的专注执行工作区：装配数据、动作与各区域子组件。 */
import { Button, Empty } from 'antd';
import { PageFrame } from '../../../shared/ui';
import { useExecutionWorkbench } from '../model/useExecutionWorkbench';
import { useExecutionActions } from '../model/useExecutionActions';
import { ExecutionTopBar } from './ExecutionTopBar';
import { ExecutionCasePanel } from './ExecutionCasePanel';
import { ExecutionNotePanel } from './ExecutionNotePanel';
import { ExecutionOverlays } from './ExecutionOverlays';

export function ExecutionWorkbench() {
  const wb = useExecutionWorkbench();
  const actions = useExecutionActions(wb);

  if (!wb.round) {
    if (!wb.loadFailed) return null; // 正常加载中保持空白等待
    return (
      <PageFrame title="执行页">
        <div style={{ display: 'flex', justifyContent: 'center', padding: '80px 0' }}>
          <Empty description="轮次数据加载失败，请检查网络后重试">
            <Button type="primary" onClick={() => void wb.load()}>重试</Button>
          </Empty>
        </div>
      </PageFrame>
    );
  }

  return (
    <div className="exec-workspace">
      <ExecutionTopBar wb={wb} actions={actions}>
        <div className="exec-workspace-grid">
          <ExecutionCasePanel wb={wb} actions={actions} />
          <ExecutionNotePanel wb={wb} actions={actions} />
        </div>
      </ExecutionTopBar>
      <ExecutionOverlays wb={wb} actions={actions} />
    </div>
  );
}
