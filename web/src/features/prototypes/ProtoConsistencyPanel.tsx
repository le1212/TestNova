/**
 * 原文-原型一致性走查面板（批次二）：绑定章节原文 ↔ 画板图逐组对比，差异分四类呈现。
 * 章节文本用阅读器同一套 parseRequirementSections 的结果（requirement.sections 即其产物），
 * 服务端不做第二套解析。结果是评审证据而非结论：处理后建议重新走查刷新。
 * 走查范围 = 当前查看的原型：结果缓存按需求 + 原型取行，未绑定原型只显示「尚未走查」，
 * 不再显示其他原型的历史结果（缓存行的 walk_snapshot 与当前快照比对，变化即标「已过期」）。
 */
import { useEffect, useState } from 'react';
import { Alert, App as AntApp, Button, Collapse, Tag, Tooltip } from 'antd';
import { InfoCircleOutlined, RightOutlined, SafetyOutlined, WarningOutlined } from '@ant-design/icons';
import { readConsistencyWalk, runConsistencyWalk } from '../../entities/prototype';
import { errorText } from '../../shared/lib/errorText';
import type { ReaderSection } from '../../entities/requirement';

interface LinkRow {
  id: number;
  board_id: number | null;
  board_name: string;
  section_id: string | null;
  section_title: string | null;
  drifted: number;
  image_url?: string | null;
}

interface DiffRow {
  kind: 'field_missing' | 'state_missing' | 'flow_gap' | 'copy_mismatch';
  severity: 'high' | 'medium' | 'low';
  message: string;
  section_id: string | null;
  board_id: number | null;
}

interface WalkResponse {
  run_id: number;
  group_count: number;
  board_count: number;
  diffs: DiffRow[];
  warnings: string[];
  failures: string[];
}

/** 上次走查结果缓存（服务端 proto_consistency_runs 按需求 + 原型的最新行）：面板挂载时恢复展示 */
interface WalkRunRestore {
  id: number;
  diffs: DiffRow[];
  warnings: string[];
  failures: string[];
  group_count: number;
  board_count: number;
  walk_snapshot: string;
  creator_name: string | null;
  created_at: string;
}

const KIND_LABEL: Record<DiffRow['kind'], string> = {
  field_missing: '字段缺失/多出',
  state_missing: '状态缺失',
  flow_gap: '流程断链',
  copy_mismatch: '文案不一致',
};

const KIND_COLOR: Record<DiffRow['kind'], string> = {
  field_missing: 'orange',
  state_missing: 'purple',
  flow_gap: 'red',
  copy_mismatch: 'blue',
};

const SEVERITY_ORDER: DiffRow['severity'][] = ['high', 'medium', 'low'];
const SEVERITY_LABEL: Record<DiffRow['severity'], string> = { high: '高', medium: '中', low: '低' };

/** 单条差异：标签 + 摘要（默认 2 行截断）+ 展开收起 + 定位信息 */
function WalkDiffItem({ diff }: { diff: DiffRow }) {
  const [expanded, setExpanded] = useState(false);
  const loc = [diff.section_id ? `章节 ${diff.section_id}` : '文档级', diff.board_id ? `画板 #${diff.board_id}` : ''].filter(Boolean).join(' · ');
  return (
    <div className="proto-walk-item">
      <div className="proto-walk-item-head">
        <Tag color={KIND_COLOR[diff.kind]}>{KIND_LABEL[diff.kind]}</Tag>
        <span className={`proto-walk-item-msg${expanded ? ' is-expanded' : ''}`}>{diff.message}</span>
        <button type="button" className="proto-walk-item-toggle" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '收起' : '全文'}
        </button>
      </div>
      <div className="proto-walk-item-loc">{loc}</div>
    </div>
  );
}

/** 与服务端相同的分组快照口径：绑定章节 id/标题/正文长度 + 画板 id，判定「上次结果是否还反映当前绑定」 */
function snapshotKey(sections: ReaderSection[], links: LinkRow[]): string {
  const sectionById = new Map(sections.map((s) => [s.id, s]));
  const parts = links
    .filter((l) => l.board_id && !l.drifted && l.image_url)
    .map((l) => {
      const section = l.section_id ? sectionById.get(l.section_id) : undefined;
      return {
        s: l.section_id,
        t: l.section_title || section?.title || '文档级绑定',
        x: section ? `${section.title}\n${section.body}`.trim().length : 0,
        b: [l.board_id],
      };
    })
    .sort((a, b) => String(a.s).localeCompare(String(b.s)));
  return JSON.stringify(parts);
}

interface ProtoConsistencyPanelProps {
  requirementId: number;
  /** 走查范围：结果缓存按需求 + 原型存取，未传（无选中原型）不恢复任何历史结果 */
  prototypeId: number | null;
  sections: ReaderSection[];
  links: LinkRow[];
}

export default function ProtoConsistencyPanel({ requirementId, prototypeId, sections, links }: ProtoConsistencyPanelProps) {
  const { message } = AntApp.useApp();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<WalkResponse | null>(null);
  /** 上次走查对应的绑定快照：发起时来自客户端实时计算，恢复时来自服务端 walk_snapshot，如实比对当前快照 */
  const [ranSnapshot, setRanSnapshot] = useState('');
  const [error, setError] = useState('');
  /** 默认展开全部优先级组：侧栏面板窄，逐组二次折叠是多余动作 */
  const [closedSeverity, setClosedSeverity] = useState<Set<DiffRow['severity']>>(new Set());
  const toggleSeverity = (severity: DiffRow['severity']) =>
    setClosedSeverity((prev) => {
      const next = new Set(prev);
      if (next.has(severity)) next.delete(severity);
      else next.add(severity);
      return next;
    });

  const currentSnapshot = snapshotKey(sections, links);
  const stale = Boolean(result) && ranSnapshot !== currentSnapshot;
  const usableLinks = links.filter((l) => l.board_id && !l.drifted && l.image_url);

  /* 切换原型时清空上一个原型的走查结果并中止在途恢复请求，防止旧结果错挂到新原型 */
  useEffect(() => {
    setResult(null);
    setRanSnapshot('');
    setError('');
  }, [requirementId, prototypeId]);

  /* 面板挂载/切换原型后恢复该原型的最近一次走查结果；绑定与章节内容变化由 stale 标记提示 */
  useEffect(() => {
    if (!requirementId || !prototypeId) return;
    const controller = new AbortController();
    (async () => {
      try {
        const { data } = await readConsistencyWalk<{ run: WalkRunRestore | null; available: boolean }>(
          { requirement_id: requirementId, prototype_id: prototypeId },
          controller.signal,
        );
        if (!data.run) return;
        setResult({
          run_id: data.run.id,
          group_count: data.run.group_count,
          board_count: data.run.board_count,
          diffs: data.run.diffs,
          warnings: data.run.warnings,
          failures: data.run.failures,
        });
        // 恢复的 run 保留服务端存回的当时快照：与当前绑定如实比对，变化即标「已过期」
        setRanSnapshot(data.run.walk_snapshot);
      } catch {
        // 恢复失败静默降级为「尚未走查」，不阻断用户重新发起
      }
    })();
    return () => controller.abort();
  }, [requirementId, prototypeId]);

  const run = async () => {
    const sectionById = new Map(sections.map((s) => [s.id, s]));
    const groupMap = new Map<string, { section_id: string | null; section_title: string; text: string; boards: Array<{ id: number; name: string }> }>();
    for (const link of usableLinks) {
      const section = link.section_id ? sectionById.get(link.section_id) : undefined;
      const key = link.section_id || '__doc__';
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          section_id: link.section_id,
          section_title: link.section_title || section?.title || '文档级绑定',
          text: section ? `${section.title}\n${section.body}`.trim().slice(0, 8000) : '',
          boards: [],
        });
      }
      const group = groupMap.get(key)!;
      if (group.boards.length < 6) group.boards.push({ id: link.board_id as number, name: link.board_name });
    }
    const groups = [...groupMap.values()];
    if (!groups.length) {
      message.warning('没有可走查的绑定：请先把画板绑定到章节');
      return;
    }
    setRunning(true);
    setError('');
    try {
      // prototype_id 不随 body 发送：服务端从分组画板归属推导并校验，客户端声明不参与判定
      const { data } = await runConsistencyWalk<WalkResponse>({ requirement_id: requirementId, groups, walk_snapshot: currentSnapshot });
      setResult(data);
      setRanSnapshot(currentSnapshot);
      if (data.diffs.length) message.warning(`走查完成：发现 ${data.diffs.length} 处差异`);
      else message.success(`走查完成：${data.group_count} 个绑定组未发现原文与画板的差异`);
    } catch (caughtError: unknown) {
      setError(errorText(caughtError, '走查失败，请稍后重试'));
    } finally {
      setRunning(false);
    }
  };

  const groups = result
    ? SEVERITY_ORDER.map((severity) => ({ severity, items: result.diffs.filter((d) => d.severity === severity) })).filter((g) => g.items.length)
    : [];
  const diffCount = result?.diffs.length ?? 0;

  return (
    <div className="proto-walk">
      <Collapse
        size="small"
        className="proto-walk-collapse"
        items={[{
          key: 'walk',
          label: (
            <span className="proto-walk-head">
              <span className="proto-walk-title">一致性走查</span>
              <Tooltip title="AI 对比绑定章节的原文与画板图，输出字段/状态/流程/文案四类差异，作为需求评审证据；只呈现不改动数据">
                <InfoCircleOutlined className="proto-walk-info" />
              </Tooltip>
              {result && stale && <Tooltip title="绑定或章节内容已变化，结果不再反映当前状态"><Tag color="orange">已过期</Tag></Tooltip>}
              {result && !stale && (
                <span className="proto-walk-meta">
                  {result.group_count} 组 · {diffCount ? `${diffCount} 差异` : '无差异'}
                </span>
              )}
            </span>
          ),
          children: (
            <div className="proto-walk-body">
              {error && <Alert type="error" showIcon className="proto-walk-alert" message={error} />}
              {result && (
                <>
                  <div className="proto-walk-summary">
                    <span className="proto-walk-meta">
                      {result.group_count} 个绑定组 · {result.board_count} 张画板 · {result.diffs.length} 处差异
                      {result.failures.length ? ` · ${result.failures.length} 组失败` : ''}
                    </span>
                    <Button
                      size="small"
                      icon={<SafetyOutlined />}
                      loading={running}
                      disabled={!usableLinks.length}
                      onClick={() => void run()}
                    >
                      重新走查
                    </Button>
                  </div>
                  {groups.map((group) => (
                    <div key={group.severity} className="proto-walk-group">
                      <button type="button" className="proto-walk-group-head" onClick={() => toggleSeverity(group.severity)}>
                        <span className={`proto-walk-group-arrow${closedSeverity.has(group.severity) ? '' : ' is-open'}`}><RightOutlined /></span>
                        <span className="proto-walk-group-label">{SEVERITY_LABEL[group.severity]}（{group.items.length}）</span>
                      </button>
                      {!closedSeverity.has(group.severity) && group.items.map((diff, index) => (
                        <WalkDiffItem key={index} diff={diff} />
                      ))}
                    </div>
                  ))}
                  {result.warnings.length > 0 && (
                    <div className="proto-walk-warnings">
                      <div className="proto-walk-warnings-head">
                        <WarningOutlined className="proto-walk-warnings-icon" />
                        <span>{result.warnings.length} 条原文与画板的冲突提示</span>
                      </div>
                      <ul className="proto-walk-warning-list">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                    </div>
                  )}
                  {result.failures.length > 0 && (
                    <Alert type="error" showIcon className="proto-walk-alert" message={`有 ${result.failures.length} 组走查失败被跳过`} description={result.failures[0]} />
                  )}
                </>
              )}
              {!result && (
                <div className="proto-walk-summary">
                  <span className="proto-walk-meta">尚未走查：绑定章节后发起走查，AI 输出四类差异作为评审证据</span>
                  <Button
                    size="small"
                    icon={<SafetyOutlined />}
                    loading={running}
                    disabled={!usableLinks.length}
                    onClick={() => void run()}
                  >
                    开始走查
                  </Button>
                </div>
              )}
            </div>
          ),
        }]}
      />
    </div>
  );
}
