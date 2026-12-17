/** 质量报告：数据统计（版本执行统计）与报告中心（报告清单/阅读/导出）合并模块，对标 MeterSphere 报表统计的「看板 + 报告」双页签。AI 入口由各页签内容自带（保持原页面行为不变）。 */
import { Tabs } from 'antd';
import { FileDoneOutlined, PieChartOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { useState } from 'react';
import { Button, Space } from 'antd';
import { PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { PageFrame } from '../shared/ui';
import Stats from './Stats';
import Reports from './Reports';

/** 页签定义：key 同步写入 URL ?tab=，深链与刷新均能还原。 */
const TAB_ITEMS = [
  { key: 'stats', label: '数据统计', icon: <PieChartOutlined /> },
  { key: 'reports', label: '报告中心', icon: <FileDoneOutlined /> },
] as const;

type TabKey = (typeof TAB_ITEMS)[number]['key'];

const isTabKey = (value: string | null): value is TabKey =>
  TAB_ITEMS.some((item) => item.key === value);

export default function QualityReports() {
  // 页签化后报告入口必须常驻（原来只在空态展示，列表非空时无法新建——交互闭环断裂）。
  // actionRequest 为递增计数，Reports 监听变化弹出对应 Modal（键：'generate' | 'create'）。
  const [actionRequest, setActionRequest] = useState<{ kind: 'generate' | 'create'; seq: number } | null>(null);
  const [params, setParams] = useSearchParams();

  const activeTab: TabKey = isTabKey(params.get('tab')) ? (params.get('tab') as TabKey) : 'stats';

  const changeTab = (key: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', key);
    setParams(next, { replace: true });
  };

  return (
    <PageFrame
      className="quality-reports-page"
      title="质量报告"
      actions={(
        <Space>
          <Button icon={<ThunderboltOutlined />} onClick={() => setActionRequest({ kind: 'generate', seq: Date.now() })}>生成报告</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setActionRequest({ kind: 'create', seq: Date.now() })}>新建报告</Button>
        </Space>
      )}
    >
      <Tabs
        className="quality-reports-tabs"
        activeKey={activeTab}
        onChange={changeTab}
        items={TAB_ITEMS.map((item) => ({
          key: item.key,
          label: <span className="quality-reports-tab-label">{item.icon}{item.label}</span>,
          children: item.key === 'stats' ? <Stats /> : <Reports actionRequest={actionRequest} />,
        }))}
      />
    </PageFrame>
  );
}
