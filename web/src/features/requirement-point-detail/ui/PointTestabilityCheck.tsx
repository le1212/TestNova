/** 需求点抽屉的可测性检查卡片：AI 评审产出带置信度的建议，只读展示，不修改需求点。 */
import { Button, Popconfirm, Space, Tooltip } from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { DecisionFindings, useDecisionCheck } from '../../ai';

export default function PointTestabilityCheck({ pointId }: { pointId: number }) {
  const { data, loading, running, run } = useDecisionCheck(`/requirements/points/${pointId}/quality-check`, '可测性检查失败，请稍后重试');

  const available = data?.available ?? false;
  const button = (
    <Tooltip title={available ? undefined : 'AI 评审未配置，请管理员在「系统设置 → AI 配置」中填写对话模型配置'}>
      <Popconfirm title="将把需求点内容发送给 AI 进行评审并消耗一次模型调用" okText="开始检查" cancelText="取消" disabled={!available} onConfirm={() => void run()}>
        <Button size="small" icon={<ThunderboltOutlined />} disabled={!available} loading={running}>
          {data?.run ? '重新检查' : '开始检查'}
        </Button>
      </Popconfirm>
    </Tooltip>
  );

  return (
    <div className="card-panel requirements-testability-panel">
      <div className="requirements-testability-header">
        <span className="muted">可测性检查（AI 评审）</span>
        <Space size={8}>
          {data?.run?.created_at && (
            <span className="muted">{data.run.creator_name ? `${data.run.creator_name} · ` : ''}检查于 {data.run.created_at}</span>
          )}
          {button}
        </Space>
      </div>
      {loading ? (
        <div style={{ textAlign: 'center', padding: '18px 0' }}><GrokBall emotion={GROK_EMOTION.thinking} size={28} lite label="加载中" /></div>
      ) : running ? (
        <div style={{ textAlign: 'center', padding: '18px 0' }}><GrokBall emotion={GROK_EMOTION.thinking} size={28} lite label="检查中" /></div>
      ) : data?.run ? (
        <DecisionFindings findings={data.run.findings} staleReason={data.stale_reason} />
      ) : (
        <div className="muted requirements-testability-empty">
          用AI 评审评估该需求点的可测试性与歧义，产出带置信度的改进建议；结果仅供参考，不修改需求点。
        </div>
      )}
    </div>
  );
}
