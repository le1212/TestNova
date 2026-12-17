/** 缺陷详情的质量检查标签页：AI 评审产出带置信度的建议，只读展示，不修改缺陷字段。 */
import { Button, Popconfirm, Space, Spin, Tooltip } from 'antd';
import { RedoOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, WorkspaceSection } from '../../../shared/ui';

import { useDecisionCheck, DecisionFindings } from '../../ai';

export default function DefectQualityCheck({ defectId }: { defectId: number }) {
  const { data, loading, running, run } = useDecisionCheck(`/defects/${defectId}/quality-check`, '质量检查失败，请稍后重试');

  const runButton = (available: boolean) => (
    <Tooltip title={available ? undefined : 'AI 评审未配置，请管理员在「系统设置 → AI 配置」中填写对话模型配置'}>
      <Popconfirm title="将把缺陷内容发送给 AI 进行评审并消耗一次模型调用" okText="开始检查" cancelText="取消" disabled={!available} onConfirm={() => void run()}>
        <Button size="small" icon={<ThunderboltOutlined />} disabled={!available} loading={running}>运行质量检查</Button>
      </Popconfirm>
    </Tooltip>
  );

  if (loading) return <div className="defect-ai-summary-loading"><Spin /></div>;

  if (!data?.run) {
    return (
      <WorkspaceSection extra={runButton(data?.available ?? false)}>
        <div className="defect-ai-summary-empty">
          <GrokBall emotion={running ? GROK_EMOTION.thinking : GROK_EMOTION.curious} size={20} lite />
          <span>{running ? '正在检查…' : '尚未运行过质量检查'}</span>
        </div>
      </WorkspaceSection>
    );
  }

  return (
    <WorkspaceSection
      extra={(
        <Space size={12}>
          {data.run.created_at && <span className="muted">{data.run.creator_name ? `${data.run.creator_name} · ` : ''}检查于 {data.run.created_at}</span>}
          <Popconfirm title="重新检查将再次调用 AI 模型" okText="重新检查" cancelText="取消" disabled={!data.available} onConfirm={() => void run()}>
            <Button size="small" icon={<RedoOutlined />} disabled={!data.available} loading={running}>重新检查</Button>
          </Popconfirm>
        </Space>
      )}
    >
      <DecisionFindings findings={data.run.findings} staleReason={data.stale_reason} />
    </WorkspaceSection>
  );
}
