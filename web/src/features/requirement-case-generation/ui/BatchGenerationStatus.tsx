/** 批量生成状态区：进度、失败批、兜底点、测试点覆盖与结果提示。 */
import { Alert, Button, Progress, Space, Spin } from 'antd';
import { RobotOutlined } from '@ant-design/icons';
import type { SettledOutcome } from '../model/types';

interface CoverageItem { title: string; index: number; requirement_point_id?: number | null }

interface Props {
  runningTaskId: number | null;
  progress: { done: number; total: number; cases?: number };
  onCancel: () => void;
  fallbackPointCount: number;
  failures: string[];
  settled: SettledOutcome | null;
  testPointCoverage?: CoverageItem[] | null;
  testPointUncovered: CoverageItem[];
  resultTaskId: number | null;
  retrying: boolean;
  onRetryUncovered: (_pointIds: number[], _indexes: number[]) => void;
  starting: boolean;
  cases: unknown[];
}

export default function BatchGenerationStatus({
  runningTaskId,
  progress,
  onCancel,
  fallbackPointCount,
  failures,
  settled,
  testPointCoverage,
  testPointUncovered,
  resultTaskId,
  retrying,
  onRetryUncovered,
  starting,
  cases,
}: Props) {
  return (
    <>
        {runningTaskId && (
          <div className="requirements-batch-gen-progress">
            <Progress
              percent={progress.total ? Math.round((progress.done / progress.total) * 100) : 0}
              status="active"
              showInfo={false}
            />
            <div className="requirements-batch-gen-progress-meta">
              <span>
                生成中 {progress.total ? `${progress.done}/${progress.total} 批` : '…'}
                {progress.cases ? `，已生成 ${progress.cases} 条` : ''}
              </span>
              <Space size={8}>
                <Button size="small" danger onClick={() => onCancel()}>取消生成</Button>
              </Space>
            </div>
          </div>
        )}

        {fallbackPointCount > 0 && (
          <Alert
            type="warning"
            showIcon
            message={`${fallbackPointCount} 个需求点还没有测试点，本次已用需求点标题/描述兜底生成`}
          />
        )}

        {failures.length > 0 && (
          <Alert
            type="warning"
            showIcon
            message={`${failures.length} 批生成失败已跳过`}
            description={failures[0]}
          />
        )}

        {settled && (
          <Alert
            type="success"
            showIcon
            message={settled.reused
              ? `所选需求点已有 ${settled.reused} 条关联用例，本次未重复生成`
              : `已导入 ${settled.inserted} 条用例，其中 ${settled.linked} 条已关联需求点`}
         description="本批次已结束。可关闭抽屉回到需求点查看覆盖变化，或重新发起下一批。"
          />
        )}

        {starting && !runningTaskId && !cases.length && (
          <div className="requirements-batch-gen-loading"><Spin /> 正在创建生成任务…</div>
        )}

        {testPointCoverage && testPointCoverage.length > 0 && (
          <Alert
            type={testPointUncovered.length ? 'warning' : 'success'}
            showIcon
            message={`测试点覆盖 ${testPointCoverage.length - testPointUncovered.length}/${testPointCoverage.length}${testPointUncovered.length ? `，${testPointUncovered.length} 个测试点没有生成用例` : '，每个测试点都已有用例'}`}
            description={testPointUncovered.length ? (
              <Space size={8} wrap>
                <span>
                  未覆盖：{testPointUncovered.slice(0, 3).map((item) => item.title).join('、')}
                  {testPointUncovered.length > 3 ? ` 等 ${testPointUncovered.length} 个` : ''}
                </span>
                {resultTaskId && (
                  <Button
                    size="small"
                    icon={<RobotOutlined />}
                    loading={retrying}
                    onClick={() => onRetryUncovered(
                      [...new Set(testPointUncovered.map((item) => item.requirement_point_id).filter((id): id is number => typeof id === 'number' && id > 0))],
                      testPointUncovered.map((item) => item.index)
                    )}
                  >
                    补生成未覆盖测试点（{testPointUncovered.length}）
                  </Button>
                )}
              </Space>
            ) : undefined}
          />
        )}

    </>
  );
}
