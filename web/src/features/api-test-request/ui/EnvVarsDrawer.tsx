/**
 * 环境变量抽屉（Postman「Variables」范式）：
 * - 顶部可在项目各环境间切换查看，「设为当前环境」一步生效
 * - 基础地址独立成卡（等宽 + 一键复制），下面是变量表：名称 / 值 / 操作
 * - 值默认脱敏，支持逐条揭示、批量显示、搜索过滤、按前缀分组（变量多时默认分组）
 */
import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, Drawer, Input, Segmented, Select, Skeleton, Tag, Tooltip } from 'antd';
import {
  CheckCircleOutlined, CopyOutlined, EyeInvisibleOutlined, EyeOutlined, LinkOutlined, SearchOutlined,
} from '@ant-design/icons';
import { readApiEnvVars } from '../../../entities/api-test';
import { copyText } from '../../../shared/lib/clipboard';

interface EnvVarsData {
  name: string;
  base_url: string;
  variables: Record<string, string>;
}

interface EnvVarsDrawerProps {
  open: boolean;
  projectId?: number;
  /** 要查看的环境名（可以是未生效的环境） */
  name: string;
  environments: { id: number; name: string; base_url?: string }[];
  activeEnvironment?: string;
  onSetActive: (name: string) => void;
  onClose: () => void;
}

const GROUP_MIN = 3;

/** 值脱敏：按长度给出视觉长度提示，但不超过 16 个点。 */
function maskValue(value: string): string {
  return '•'.repeat(Math.min(Math.max(value.length, 4), 16));
}

/** 变量按 `_` 首段聚合；不足 COUNT 个的分组归入「其他」，避免碎片化。 */
function groupVariables(entries: Array<[string, string]>): Array<{ name: string; items: Array<[string, string]> }> {
  const buckets = new Map<string, Array<[string, string]>>();
  for (const entry of entries) {
    const prefix = entry[0].includes('_') ? entry[0].slice(0, entry[0].indexOf('_')) : '';
    const key = prefix || '其他';
    buckets.set(key, [...(buckets.get(key) || []), entry]);
  }
  const groups: Array<{ name: string; items: Array<[string, string]> }> = [];
  const misc: Array<[string, string]> = [];
  for (const [name, items] of buckets) {
    if (name !== '其他' && items.length >= GROUP_MIN) groups.push({ name, items });
    else misc.push(...items);
  }
  groups.sort((a, b) => b.items.length - a.items.length);
  if (misc.length) groups.push({ name: '其他', items: misc });
  return groups;
}

export default function EnvVarsDrawer({
  open, projectId, name, environments, activeEnvironment, onSetActive, onClose,
}: EnvVarsDrawerProps) {
  const { message } = AntApp.useApp();
  const [viewName, setViewName] = useState(name);
  const [data, setData] = useState<EnvVarsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<'group' | 'flat'>('group');

  // 打开或换环境时回到干净视图（值的揭示状态由下面的取数流程统一重置）
  useEffect(() => {
    setViewName(name);
    setKeyword('');
  }, [name, open]);

  useEffect(() => {
    if (!open || !projectId || !viewName) {
      setData(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError('');
    setRevealed(new Set());
    readApiEnvVars(projectId, viewName)
      .then(({ data: payload }) => { if (alive) setData(payload); })
      .catch(() => { if (alive) { setData(null); setError('变量加载失败，请确认服务可用后重试'); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, projectId, viewName]);

  const entries = useMemo<Array<[string, string]>>(() => Object.entries(data?.variables || {}), [data]);
  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter(([key, value]) => key.toLowerCase().includes(needle) || value.toLowerCase().includes(needle));
  }, [entries, keyword]);

  const groups = useMemo(() => groupVariables(filtered), [filtered]);
  const hasGroups = groups.length > 1;
  const allRevealed = filtered.length > 0 && filtered.every(([key]) => revealed.has(key));

  const copyValue = async (value: string, label: string) => {
    try {
      await copyText(value);
      message.success(`已复制 ${label}`);
    } catch {
      message.error('复制失败');
    }
  };

  const toggleOne = (key: string) => {
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAll = () => {
    setRevealed(allRevealed ? new Set() : new Set(filtered.map(([key]) => key)));
  };

  const renderRow = ([key, value]: [string, string]) => {
    const isRevealed = revealed.has(key);
    const isEmpty = value === '';
    return (
      <div className="ev-row" key={key}>
        <span className="ev-key" title={key}>{key}</span>
        <span className={`ev-value ${isEmpty ? 'is-empty' : ''}`}>
          {isEmpty ? '未设置' : isRevealed ? value : maskValue(value)}
        </span>
        <span className="ev-actions">
          {!isEmpty && (
            <Tooltip title={isRevealed ? '隐藏值' : '显示值'}>
              <Button size="small" type="text" icon={isRevealed ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={() => toggleOne(key)} />
            </Tooltip>
          )}
          <Tooltip title="复制变量名">
            <Button size="small" type="text" icon={<LinkOutlined />} onClick={() => void copyValue(`{{${key}}}`, `{{${key}}}`)} />
          </Tooltip>
          {!isEmpty && (
            <Tooltip title="复制值">
              <Button size="small" type="text" icon={<CopyOutlined />} onClick={() => void copyValue(value, key)} />
            </Tooltip>
          )}
        </span>
      </div>
    );
  };

  const body = () => {
    if (loading) return <div className="ev-pad"><Skeleton active paragraph={{ rows: 8 }} /></div>;
    if (error) return <div className="ev-pad ev-error">{error}</div>;
    if (!data) return null;
    if (!entries.length) {
      return (
        <div className="ev-pad ev-hint">
          该环境还没有变量。在「自动化资产 → 环境」中维护后，这里即可查看与复制。
        </div>
      );
    }
    if (!filtered.length) {
      return <div className="ev-pad ev-hint">没有匹配「{keyword.trim()}」的变量。</div>;
    }
    if (mode === 'group' && hasGroups) {
      return (
        <div className="ev-groups">
          {groups.map((group) => (
            <section className="ev-group" key={group.name}>
              <div className="ev-group-head">
                <span className="ev-group-name">{group.name}</span>
                <span className="ev-group-count">{group.items.length}</span>
              </div>
              {group.items.map(renderRow)}
            </section>
          ))}
        </div>
      );
    }
    return <div className="ev-groups">{filtered.map(renderRow)}</div>;
  };

  return (
    <Drawer
      rootClassName="env-vars-drawer"
      open={open}
      onClose={onClose}
      width={520}
      title={(
        <div className="ev-titlebar">
          <span className="ev-title">变量</span>
          <Select
            size="small"
            className="ev-env-select"
            value={viewName || undefined}
            onChange={setViewName}
            placeholder="选择环境"
            popupMatchSelectWidth={false}
            options={environments.map((e) => ({ value: e.name, label: e.name }))}
          />
          {viewName && viewName !== activeEnvironment && (
            <Tooltip title="把该环境设为当前请求使用的环境">
              <Button size="small" type="link" icon={<CheckCircleOutlined />} onClick={() => { onSetActive(viewName); message.success(`已切换到「${viewName}」`); }}>
                设为当前环境
              </Button>
            </Tooltip>
          )}
        </div>
      )}
    >
      <div className="ev-shell">
        <div className="ev-base">
          <span className="ev-base-label">基础地址</span>
          <div className="ev-base-row">
            <code className="ev-base-value">{data?.base_url || '未配置'}</code>
            {data?.base_url ? (
              <Tooltip title="复制基础地址">
                <Button size="small" type="text" icon={<CopyOutlined />} onClick={() => void copyValue(data.base_url, '基础地址')} />
              </Tooltip>
            ) : null}
          </div>
          <div className="ev-base-hint">相对地址（如 <code>/v1/order/list</code>）在发送时会拼到这里</div>
        </div>

        <div className="ev-toolbar">
          <Input
            size="small"
            allowClear
            className="ev-search"
            placeholder="搜索变量名或值"
            prefix={<SearchOutlined style={{ color: '#a7b1c2' }} />}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          {hasGroups && (
            <Segmented
              size="small"
              value={mode}
              onChange={(v) => setMode(v as 'group' | 'flat')}
              options={[{ label: '分组', value: 'group' }, { label: '平铺', value: 'flat' }]}
            />
          )}
          <Tooltip title={allRevealed ? '隐藏所有值' : '显示所有值'}>
            <Button size="small" icon={allRevealed ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={toggleAll} disabled={!filtered.length} />
          </Tooltip>
        </div>

        <div className="ev-count">
          <Tag bordered={false} style={{ marginRight: 0 }}>{filtered.length} / {entries.length}</Tag>
          <span>个变量{keyword.trim() ? '（已过滤）' : ''}</span>
        </div>

        <div className="ev-table-head">
          <span>变量名</span>
          <span>值</span>
          <span className="ev-actions-head">操作</span>
        </div>

        <div className="ev-body">{body()}</div>

        <div className="ev-foot">
          发送请求时以 <code>{'{{变量名}}'}</code> 插值；当前生效环境：
          <b>{activeEnvironment || '未选择'}</b>
        </div>
      </div>
    </Drawer>
  );
}
