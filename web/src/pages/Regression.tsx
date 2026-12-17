/** 变更回归：GitLab 推送历史 → 回归候选评审 → 生成回归轮次，复用现有执行/缺陷链路。 */
import { App as AntApp, Button, Space, Tabs } from 'antd';
import { LinkOutlined, ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { Metric, MetricStrip, PageFrame } from '../shared/ui';

import './Regression.css';
import { useRegressionData, useRegressionReview, useRegressionConfig, useRegressionExpand, buildRegressionPanes, RegressionDialogs, EMPTY_FILTERS, formatDateTime, reasonTags } from '../widgets/regression-workspace';

export default function Regression() {
  const data = useRegressionData();
  const review = useRegressionReview(data);
  const config = useRegressionConfig(data, review);
  data.loadWebhookSecretsRef.current = config.loadWebhookSecrets;
  const expand = useRegressionExpand(data, review, config);
  const view = { ...data, ...review, ...config, ...expand };

  const {
    tab,
    setTab,
    setRefreshTick,
    repos,
    overview,
    batches,
    pushTotal,
    setGovernorOpen,
    reloadConfig,
    canWrite,
    startSync,
  } = view;

  const { pushPane, batchPane, configPane } = buildRegressionPanes(view);

  return (
    <PageFrame
      className="regression-page"
      title="变更回归"
      subtitle="每日自动同步，候选范围人工确认"
      actions={(
        <Space wrap>
          <Button icon={<ReloadOutlined />} onClick={() => { setRefreshTick((value) => value + 1); void reloadConfig(); }}>刷新</Button>
          <Button icon={<LinkOutlined />} onClick={() => setGovernorOpen(true)}>覆盖治理</Button>
          <Button type="primary" icon={<SyncOutlined />} disabled={!canWrite || !repos.length} onClick={() => void startSync()}>立即同步</Button>
        </Space>
      )}
    >
      <MetricStrip>
        <Metric label="接入仓库" value={overview.repositories ?? 0} hint="启用同步的仓库数" />
        <Metric label="近 7 天推送" value={overview.pushes_7d ?? 0} hint={`最近同步 ${formatDateTime(overview.last_sync_at)}`} />
        <Metric label="待评审候选" value={overview.pending_candidates ?? 0} tone="warning" hint={`其中必测 ${overview.must_pending ?? 0} 条`} />
        <Metric label="回归批次" value={overview.batches ?? 0} tone="accent" hint={overview.ai_accept_rate != null ? `AI 建议采纳率 ${overview.ai_accept_rate}%` : `已确认用例 ${overview.accepted_candidates ?? 0} 条`} />
      </MetricStrip>

      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: 'pushes', label: `推送历史${pushTotal ? `（${pushTotal}）` : ''}`, children: pushPane },
          { key: 'batches', label: `回归批次${batches.length ? `（${batches.length}）` : ''}`, children: batchPane },
          { key: 'config', label: '仓库与规则', children: configPane, forceRender: true },
        ]}
      />

      <RegressionDialogs view={view} />
    </PageFrame>
  );
}
