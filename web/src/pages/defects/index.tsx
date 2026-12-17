/** 缺陷管理路由：只装配队列/质量分析页签与页面级 AI 助手。 */
import { lazy, Suspense, useState } from 'react';
import { Button, Space, Spin, Tabs, Tooltip } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStore } from '../../entities/session';
import { PageFrame, GrokBall, GROK_EMOTION } from '../../shared/ui';

import { DefectQueue } from '../../widgets/defect-queue';

const DefectAnalytics = lazy(() => import('../../widgets/defect-analytics').then((module) => ({ default: module.DefectAnalytics })));
const AiCaseParseDrawer = lazy(() => import('../../features/ai').then((module) => ({ default: module.AiCaseParseDrawer })));

export default function DefectsPage() {
  const { project } = useStore();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [aiOpen, setAiOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<React.Key[]>([]);

  /** 页签：queue=缺陷队列，analytics=质量分析；写入 URL ?tab= 供深链还原。 */
  const activeTab = params.get('tab') === 'analytics' ? 'analytics' : 'queue';
  const changeTab = (key: string) => {
    const next = new URLSearchParams(params);
    if (key === 'queue') next.delete('tab'); else next.set('tab', key);
    navigate(`/defects${next.toString() ? `?${next.toString()}` : ''}`, { replace: true });
  };

  return (
    <PageFrame
      className="defects-page"
      title="缺陷管理"
      actions={(
        <Space size={8}>
          <Tooltip title="AI 助手：基于当前页面问答与检索">
            <Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiOpen(true)} />
          </Tooltip>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/defects/new')}>新建缺陷</Button>
        </Space>
      )}
    >
      <Tabs
        className="defects-tabs"
        activeKey={activeTab}
        onChange={changeTab}
        destroyInactiveTabPane={false}
        items={[
          { key: 'queue', label: '缺陷队列', children: <DefectQueue onSelectedChange={setSelectedIds} /> },
          {
            key: 'analytics', label: '质量分析',
            children: activeTab === 'analytics' ? <Suspense fallback={<div style={{ padding: 32, textAlign: 'center' }}><Spin /></div>}><DefectAnalytics /></Suspense> : null,
          },
        ]}
      />
      {project && aiOpen && (
        <Suspense fallback={<div style={{ position: 'fixed', inset: 0, zIndex: 1100, display: 'grid', placeItems: 'center', background: 'rgba(0,0,0,0.12)' }}><Spin /></div>}>
          <AiCaseParseDrawer
            open={aiOpen}
            projectId={project.id}
            onClose={() => setAiOpen(false)}
            getPageContext={() => ({ page: 'defects', selected_ids: selectedIds.slice(0, 100) })}
          />
        </Suspense>
      )}
    </PageFrame>
  );
}
