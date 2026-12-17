/** 需求端归属治理：待确认清单（文档名 / 用例推导给出建议，一份文档一次确认）与端冲突清单。 */
import {
  useCallback,
  useEffect,
  useState } from 'react';
import { App as AntApp,
  Alert,
  Button,
  Modal,
  Select,
  Space,
  Tag,
  Tooltip,
  Empty,
} from 'antd';
import { ApartmentOutlined, CheckOutlined, ReloadOutlined, ScissorOutlined } from '@ant-design/icons';
import {
  applyPrototypeRepair,
  previewPrototypeRepair,
  readEndpointConflicts,
  readEndpointReview,
  readProjectDimensions,
  readPrototypeIntegrity,
  updateRequirementEndpoint,
} from '../api/endpointReview';

type Endpoint = { id: number; name: string };
type ReviewDoc = {
  id: number; name: string; point_total: number;
  suggestion: { endpoint_id: number; endpoint_name: string; source: 'name' | 'cases'; point_count?: number } | null;
  derived: Array<{ endpoint_id: number; endpoint_name: string; point_count: number }>;
};
type Conflict = { point_id: number; point_title: string; requirement_id: number; requirement_name: string; document_endpoint: string; case_endpoints: string };
type MixedPrototype = {
  id: number;
  name: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
  section_count: number;
  board_count: number;
  sections: Array<{ section_id: string; title: string }>;
};
type MixedDoc = {
  requirement_id: number;
  name: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
  prototypes: MixedPrototype[];
  mixed: boolean;
  shared_sections: Array<{ section_id: string; title: string; prototype_names: string[] }>;
};
type RepairPlan = {
  requirement_id: number;
  name: string;
  keep_prototype: MixedPrototype;
  endpoint: { id: number; name: string } | null;
  remove_sections: Array<{ section_id: string; title: string }>;
  needs_regeneration: Array<{ section_id: string; title: string }>;
  remove_links: number;
  remove_annotations: number;
  blocked_points: Array<{ point_id: number; title: string; section_title: string }>;
  can_apply: boolean;
  reason: string | null;
};

/** 默认保留原型：优先文档已标的端，其次章节数最多的原型。 */
function defaultKeepPrototype(doc: MixedDoc): number | undefined {
  const byEndpoint = doc.endpoint_id ? doc.prototypes.find((item) => item.endpoint_id === doc.endpoint_id) : undefined;
  if (byEndpoint) return byEndpoint.id;
  return [...doc.prototypes].sort((left, right) => right.section_count - left.section_count || left.id - right.id)[0]?.id;
}

function sectionTitles(sections: Array<{ title: string }>, limit = 6): string {
  const names = sections.slice(0, limit).map((item) => item.title || '未命名章节');
  return names.join('、') + (sections.length > limit ? ` 等 ${sections.length} 节` : '');
}

/** 端治理入口：挂在需求文档列表头部，展示待确认数量，弹窗内逐文档确认或一键采纳建议。 */
export default function RequirementEndpointReview({ projectId, onChanged }: { projectId: number; onChanged?: () => void | Promise<void> }) {
  const { message, modal } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [docs, setDocs] = useState<ReviewDoc[]>([]);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [picked, setPicked] = useState<Record<number, number | undefined>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [integrity, setIntegrity] = useState<MixedDoc[]>([]);
  const [repairKeep, setRepairKeep] = useState<Record<number, number | undefined>>({});
  const [repairPlan, setRepairPlan] = useState<RepairPlan | null>(null);
  const [previewingId, setPreviewingId] = useState<number | null>(null);
  const [applying, setApplying] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [reviewRes, conflictRes, dimensionRes, integrityRes] = await Promise.all([
        readEndpointReview(projectId),
        readEndpointConflicts(projectId),
        readProjectDimensions(projectId),
        readPrototypeIntegrity(projectId).catch(() => ({ data: [] as MixedDoc[] })),
      ]);
      setDocs(reviewRes.data || []);
      setConflicts(conflictRes.data || []);
      setEndpoints(dimensionRes.data?.endpoints || []);
      const mixedDocs = (integrityRes.data || []).filter((item: { mixed?: boolean }) => item.mixed);
      setIntegrity(mixedDocs);
      setPicked({});
      setRepairKeep((current) => {
        const next = { ...current };
        for (const doc of mixedDocs) {
          if (next[doc.requirement_id] == null) next[doc.requirement_id] = defaultKeepPrototype(doc);
        }
        return next;
      });
    } catch {
      message.error('端归属数据加载失败');
    } finally {
      setLoading(false);
    }
  }, [projectId, message]);

  useEffect(() => { if (open) void load(); }, [open, load]);

  const previewRepair = async (doc: MixedDoc) => {
    const keepPrototypeId = repairKeep[doc.requirement_id] ?? defaultKeepPrototype(doc);
    if (!keepPrototypeId) { message.warning('请选择要保留的原型'); return; }
    setPreviewingId(doc.requirement_id);
    try {
      const { data } = await previewPrototypeRepair(doc.requirement_id, keepPrototypeId);
      setRepairPlan(data);
    } catch {
      /* 全局拦截器已提示 */
    } finally {
      setPreviewingId(null);
    }
  };

  const applyRepair = async () => {
    if (!repairPlan?.can_apply || applying) return;
    setApplying(true);
    try {
      const { data } = await applyPrototypeRepair(repairPlan.requirement_id, repairPlan.keep_prototype.id);
      message.success(`已清理 ${data.removed_sections} 个外来章节、${data.removed_links} 条绑定；文档端归属：${data.endpoint?.name || '未标端'}`);
      if (data.needs_regeneration?.length) {
        modal.warning({
          title: `${data.needs_regeneration.length} 个章节需要重新生成`,
          content: `以下章节同时绑定过保留原型，正文可能已被外来原型覆盖：${sectionTitles(data.needs_regeneration, 10)}。请用保留原型的对应画板重新生成这些章节。`,
        });
      }
      setRepairPlan(null);
      await load();
      await onChanged?.();
    } catch {
      /* 全局拦截器已提示 */
    } finally {
      setApplying(false);
    }
  };

  const assign = async (doc: ReviewDoc, endpointId: number | undefined) => {
    if (!endpointId) { message.warning('请选择适用端'); return; }
    setSavingId(doc.id);
    try {
      const { data } = await updateRequirementEndpoint(doc.id, endpointId);
      message.success(`「${doc.name}」端归属已确认${data?.points_filled ? `，补齐 ${data.points_filled} 个需求点` : ''}`);
      await load();
      await onChanged?.();
    } catch {
      /* 全局拦截器已弹错 */
    } finally {
      setSavingId(null);
    }
  };
  const acceptAll = async () => {
    const targets = docs.filter((doc) => doc.suggestion);
    if (!targets.length) return;
    setSavingId(-1);
    try {
      for (const doc of targets) await updateRequirementEndpoint(doc.id, doc.suggestion!.endpoint_id);
      message.success(`已采纳 ${targets.length} 份文档的端归属建议`);
      await load();
      await onChanged?.();
    } catch {
      message.error('批量确认失败，请重试');
    } finally {
      setSavingId(null);
    }
  };

  const pendingCount = docs.length;
  return <>
    <Tooltip title="端归属治理：待确认与端冲突">
      <Button size="small" icon={<ApartmentOutlined />} onClick={() => setOpen(true)}>
        端归属{pendingCount ? ` · ${pendingCount}` : ''}
      </Button>
    </Tooltip>
    <Modal
      title="需求端归属治理"
      open={open}
      onCancel={() => setOpen(false)}
      width={760}
      footer={<Space><Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button><Button type="primary" icon={<CheckOutlined />} loading={savingId === -1} disabled={!docs.some((doc) => doc.suggestion)} onClick={() => void acceptAll()}>采纳全部建议</Button></Space>}
    >
      <div className="req-endpoint-review">
        <div className="req-endpoint-section-title">待确认文档 · {docs.length}</div>
        {!docs.length ? <Empty description="所有需求文档都已标注端" image={Empty.PRESENTED_IMAGE_SIMPLE} /> : docs.map((doc) => (
          <div className="req-endpoint-row" key={doc.id}>
            <div className="req-endpoint-main">
              <span className="req-endpoint-name">{doc.name}</span>
              <span className="muted">{doc.point_total} 个需求点</span>
              {doc.suggestion
                ? <Tag color={doc.suggestion.source === 'name' ? 'blue' : 'geekblue'}>
                  建议 {doc.suggestion.endpoint_name}（{doc.suggestion.source === 'name' ? '按文档名' : `按 ${doc.suggestion.point_count || 0} 个点的用例覆盖`}）
                </Tag>
                : <Tag>暂无建议</Tag>}
            </div>
            <Space size={8}>
              <Select
                size="small" style={{ width: 150 }} placeholder="选择适用端" allowClear
                value={picked[doc.id] ?? doc.suggestion?.endpoint_id}
                options={endpoints.map((item) => ({ value: item.id, label: item.name }))}
                onChange={(value) => setPicked((current) => ({ ...current, [doc.id]: value }))}
              />
              <Button size="small" type="primary" loading={savingId === doc.id} onClick={() => void assign(doc, picked[doc.id] ?? doc.suggestion?.endpoint_id)}>确认</Button>
            </Space>
          </div>
        ))}

        <div className="req-endpoint-section-title is-gap">端冲突 · {conflicts.length}</div>
        {!conflicts.length ? <Empty description="没有端冲突：用例覆盖的端与文档归属一致" image={Empty.PRESENTED_IMAGE_SIMPLE} /> : conflicts.map((item) => (
          <div className="req-endpoint-row" key={item.point_id}>
            <div className="req-endpoint-main">
              <span className="req-endpoint-name">{item.requirement_name} › {item.point_title}</span>
              <span className="muted">文档归属 {item.document_endpoint} ｜ 用例覆盖 {item.case_endpoints}</span>
            </div>
            <Tag color="orange">需确认</Tag>
          </div>
        ))}

        <div className="req-endpoint-section-title is-gap">混装文档 · {integrity.length}</div>
        {!integrity.length ? <Empty description="没有文档同时绑定多个原型" image={Empty.PRESENTED_IMAGE_SIMPLE} /> : integrity.map((doc) => (
          <div className="req-endpoint-row" key={doc.requirement_id}>
            <div className="req-endpoint-main">
              <span className="req-endpoint-name">{doc.name}</span>
              <span className="muted">
                {doc.prototypes.map((item) => `${item.name}（${item.section_count} 节${item.endpoint_name ? ` · ${item.endpoint_name}` : ' · 未标端'}）`).join(' ｜ ')}
              </span>
              {doc.shared_sections.length > 0 && (
                <Tag color="orange">{doc.shared_sections.length} 节同时绑定多个原型</Tag>
              )}
            </div>
            <Space size={8}>
              <Select
                size="small"
                style={{ width: 190 }}
                value={repairKeep[doc.requirement_id]}
                options={doc.prototypes.map((item) => ({ value: item.id, label: `保留 ${item.name}` }))}
                onChange={(value) => setRepairKeep((current) => ({ ...current, [doc.requirement_id]: value }))}
              />
              <Button
                size="small"
                icon={<ScissorOutlined />}
                loading={previewingId === doc.requirement_id}
                onClick={() => void previewRepair(doc)}
              >
                清理
              </Button>
            </Space>
          </div>
        ))}
      </div>
    </Modal>

    <Modal
      title={repairPlan ? `清理混装：${repairPlan.name}` : '清理混装'}
      open={Boolean(repairPlan)}
      onCancel={() => { if (!applying) setRepairPlan(null); }}
      onOk={() => void applyRepair()}
      okText="确认清理"
      okButtonProps={{ danger: true, disabled: !repairPlan?.can_apply }}
      confirmLoading={applying}
      width={620}
    >
      {repairPlan && (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type={repairPlan.can_apply ? 'info' : 'warning'}
            showIcon
            message={repairPlan.can_apply
              ? `保留「${repairPlan.keep_prototype.name}」，文档端归属改为「${repairPlan.endpoint?.name || '未标端'}」`
              : repairPlan.reason || '当前文档无法自动清理'}
          />
          <div style={{ fontSize: 13, lineHeight: '22px' }}>
            <div>将删除外来章节：{repairPlan.remove_sections.length} 节{repairPlan.remove_sections.length ? `（${sectionTitles(repairPlan.remove_sections)}）` : ''}</div>
            <div>将删除外来绑定：{repairPlan.remove_links} 条；批注：{repairPlan.remove_annotations} 条</div>
            {repairPlan.needs_regeneration.length > 0 && (
              <div style={{ color: 'var(--danger)' }}>
                同时绑定保留原型、正文可能被覆盖：{sectionTitles(repairPlan.needs_regeneration)}。清理后需用保留原型重新生成这些章节。
              </div>
            )}
            {repairPlan.blocked_points.length > 0 && (
              <div style={{ color: 'var(--danger)' }}>
                存在同名需求点，不能自动删除：{repairPlan.blocked_points.map((item) => item.title).join('、')}。
              </div>
            )}
          </div>
        </Space>
      )}
    </Modal>
  </>;
}
