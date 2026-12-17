/** 研发协作：迭代看板（进度/下钻）、研发任务工作台（筛选/流转）与发布质量门禁（预检确认）。 */
import { useEffect, useMemo, useState } from 'react';
import {
  App as AntApp,
  Button,
  Drawer,
  Form,
  Input,
  List,
  Popconfirm,
  Progress,
  Select,
  Space,
  Tabs,
  Tag,
  Tooltip,
  Empty,
} from 'antd';
import {
  CheckOutlined, DeleteOutlined, EditOutlined, PlayCircleOutlined,
  PlusOutlined, SafetyCertificateOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { useDebouncedSearch } from '../model/useDebouncedSearch';
import { GrokBall, GROK_EMOTION, PageFrame, WorkspaceSection, ResizableTable } from '../../../shared/ui';
import { useStore } from '../../../entities/session';
import { approveRelease as requestApproveRelease, createIteration, createRelease, createTask, deleteIteration, deleteTask, getReleaseGate, getRequirementTree, listCollaborationMembers, listIterations, listReleases, listRequirementPoints, listTasks, updateIteration, updateTask } from '../../../entities/collaboration';
import { searchProjectDefects } from '../../../entities/defect';
import { listProjectDimensions } from '../../../entities/project';
import { listVersions } from '../../../entities/version';
import { AiCaseParseDrawer } from '../../../features/ai';
import { CollaborationEditorModal, CollaborationGateModal, ITERATION_STATUS, TASK_STATUS, TASK_TYPE_LABEL, type EditorTarget } from './CollaborationModals';
const RELEASE_STATUS: Record<string, { label: string; color: string }> = { planned: { label: '待发布', color: 'gold' }, approved: { label: '已发布', color: 'green' } };
const PRIORITY_COLOR: Record<string, string> = { P0: 'red', P1: 'orange', P2: 'blue', P3: 'default' };
const NEXT_TASK_STATUS: Record<string, string | null> = { todo: 'in_progress', in_progress: 'done', done: null };
export default function CollaborationWorkspace() {
  const { project, user } = useStore();
  const { message } = AntApp.useApp();
  const navigate = useNavigate();
  const canWrite = ['admin', 'member'].includes(user?.role || '');
  const [iterations, setIterations] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [releases, setReleases] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [versions, setVersions] = useState<any[]>([]);
  const [requirementTree, setRequirementTree] = useState<any[]>([]);
  // 需求点按下钻缓存（key = 文档id|分类），分类展开时才拉取该分类下的全部点——不做「前 N 个」截断
  const [pointCache, setPointCache] = useState<Record<string, any[]>>({});
  const [searchPointResults, setSearchPointResults] = useState<any[] | null>(null);
  const [treeExpandedKeys, setTreeExpandedKeys] = useState<string[]>([]);
  const [selectedPointDetail, setSelectedPointDetail] = useState<any | null>(null);
  const [endpointOptions, setEndpointOptions] = useState<Array<{ id: number; name: string }>>([]);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [drill, setDrill] = useState<any | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [taskFilter, setTaskFilter] = useState<{ iteration?: number; status?: string; assignee?: number | 'me'; endpoint?: number }>({});
  const [defectOptions, setDefectOptions] = useState<Array<{ value: number; label: string }>>([]);
  const [gateRelease, setGateRelease] = useState<any | null>(null);
  const [gateBlockers, setGateBlockers] = useState<Record<string, number> | null>(null);
  const [gateLoading, setGateLoading] = useState(false);
  const [approving, setApproving] = useState(false);
  const [form] = Form.useForm();

  const load = async () => {
    if (!project) return;
    const [iterationRes, taskRes, releaseRes, memberRes, versionRes, treeRes, dimensionRes] = await Promise.all([
      listIterations(project.id),
      listTasks(project.id),
      listReleases(project.id),
      listCollaborationMembers(project.id),
      listVersions(project.id),
      getRequirementTree(project.id),
      listProjectDimensions(project.id),
    ]);
    setIterations(iterationRes.data || []); setTasks(taskRes.data || []); setReleases(releaseRes.data || []);
    setMembers(memberRes.data || []); setVersions(versionRes.data || []);
    setRequirementTree(treeRes.data || []); setEndpointOptions(dimensionRes.data?.endpoints || []);
  };

  useEffect(() => { load().catch(() => message.error('研发协作数据加载失败')); }, [project?.id]);
  const memberOptions = members.map((item) => ({ value: item.id, label: item.display_name || item.username }));
  // 迭代进度与关联缺陷由任务列表派生，无需额外接口
  const taskStats = useMemo(() => {
    const map = new Map<number, { total: number; done: number; defectIds: Set<number> }>();
    for (const task of tasks) {
      if (!task.iteration_id) continue;
      const stats = map.get(task.iteration_id) || { total: 0, done: 0, defectIds: new Set<number>() };
      stats.total += 1;
      if (task.status === 'done') stats.done += 1;
      if (task.defect_id) stats.defectIds.add(task.defect_id);
      map.set(task.iteration_id, stats);
    }
    return map;
  }, [tasks]);
  const filteredTasks = useMemo(() => tasks.filter((task) => (
    (!taskFilter.iteration || task.iteration_id === taskFilter.iteration)
    && (!taskFilter.status || task.status === taskFilter.status)
    && (!taskFilter.assignee || (taskFilter.assignee === 'me' ? task.assignee_user_id === user?.id : task.assignee_user_id === taskFilter.assignee))
    && (!taskFilter.endpoint || task.endpoint_id === taskFilter.endpoint)
  )), [tasks, taskFilter, user?.id]);
  const taskCounts = useMemo(() => {
    const counts = { todo: 0, in_progress: 0, done: 0 } as Record<string, number>;
    for (const task of filteredTasks) if (counts[task.status] !== undefined) counts[task.status] += 1;
    return counts;
  }, [filteredTasks]);
  const activeDrill = drill ? iterations.find((item) => item.id === drill.id) || drill : null;
  const drillTasks = useMemo(() => (activeDrill ? tasks.filter((task) => task.iteration_id === activeDrill.id) : []), [activeDrill, tasks]);
  const drillDefects = useMemo(() => {
    const map = new Map<number, any>();
    for (const task of drillTasks) {
      if (task.defect_id) map.set(task.defect_id, { id: task.defect_id, defect_no: task.defect_no, title: task.defect_title });
    }
    return [...map.values()];
  }, [drillTasks]);
  const gateSnapshot = useMemo(() => {
    if (!gateRelease || gateRelease.status !== 'approved') return null;
    try { return JSON.parse(gateRelease.gate_snapshot || '{}'); } catch { return {}; }
  }, [gateRelease]);
  const gateAllPass = gateBlockers !== null && Object.values(gateBlockers).every((value) => value === 0);

  /* ---------- 关联需求点：文档 › 分类 › 需求点 三层树 ---------- */
  const pointNode = (point: any) => ({
    value: point.id,
    key: `point:${point.id}`,
    isLeaf: true,
    path: `${point.requirement_name || '未知文档'} › ${point.category || '未分类'} › ${point.title}`,
    title: <span className="collab-req-point">
      <span className="collab-req-point-title">{point.title}</span>
      <em>{point.endpoint_names || '未标端'}</em>
      <b>{Number(point.case_count || 0)} 用例</b>
    </span>,
  });
  // 导航树来自 requirement-tree（文档/分类点数），分类展开时懒加载该分类全部需求点；搜索时用服务端结果临时替换树
  const pointTreeData = useMemo(() => {
    if (searchPointResults) {
      const docs = new Map<number, any>();
      for (const point of searchPointResults) {
        if (!docs.has(point.requirement_id)) docs.set(point.requirement_id, { id: point.requirement_id, name: point.requirement_name, cats: new Map<string, any[]>() });
        const doc = docs.get(point.requirement_id);
        const category = point.category || '未分类';
        if (!doc.cats.has(category)) doc.cats.set(category, []);
        doc.cats.get(category).push(point);
      }
      return [...docs.values()].map((doc) => ({
        value: `doc:${doc.id}`, key: `doc:${doc.id}`, selectable: false,
        title: <span className="collab-req-node">{doc.name}<i>{[...doc.cats.values()].reduce((sum, list) => sum + list.length, 0)} 命中</i></span>,
        children: [...doc.cats.entries()].map(([category, list]) => ({
          value: `cat:${doc.id}|${category}`, key: `cat:${doc.id}|${category}`, selectable: false,
          title: <span className="collab-req-node">{category}<i>{list.length}</i></span>,
          children: list.map(pointNode),
        })),
      }));
    }
    return requirementTree.map((doc) => ({
      value: `doc:${doc.id}`, key: `doc:${doc.id}`, selectable: false,
      title: <span className="collab-req-node">{doc.endpoint_name ? <em className="collab-req-endpoint">{doc.endpoint_name}</em> : null}{doc.name}<i>{doc.point_total} 点</i></span>,
      children: doc.categories.map((category: any) => {
        const cacheKey = `${doc.id}|${category.name}`;
        const cached = pointCache[cacheKey];
        return {
          value: `cat:${cacheKey}`, key: `cat:${cacheKey}`, selectable: false,
          title: <span className="collab-req-node">{category.name}<i>{category.point_total} 点</i></span>,
          children: cached ? cached.map(pointNode) : undefined,
        };
      }),
    }));
  }, [requirementTree, pointCache, searchPointResults]);

  const findPointById = (id?: number | null): any | null => {
    if (!id) return null;
    for (const list of Object.values(pointCache)) {
      const hit = list.find((item) => item.id === id);
      if (hit) return hit;
    }
    return searchPointResults?.find((item) => item.id === id) || null;
  };
  /** 把需求点并入下钻缓存并展开到它所在路径，保证树里始终能看到已选值（搜索后清空、编辑历史任务都依赖它）。 */
  const cachePoint = (point: any) => {
    if (!point?.requirement_id) return;
    const cacheKey = `${point.requirement_id}|${point.category || '未分类'}`;
    setPointCache((cache) => {
      const existing = cache[cacheKey] || [];
      return existing.some((item) => item.id === point.id) ? cache : { ...cache, [cacheKey]: [point, ...existing] };
    });
    setTreeExpandedKeys([`doc:${point.requirement_id}`, `cat:${cacheKey}`]);
  };
  const loadCategoryPoints = async (docId: number, category: string) => {
    if (!project) return;
    const cacheKey = `${docId}|${category}`;
    if (pointCache[cacheKey]) return;
    const { data } = await listRequirementPoints({ project_id: project.id, requirement_id: docId, category, limit: 500 });
    setPointCache((cache) => ({ ...cache, [cacheKey]: data || [] }));
  };
  // TreeSelect 懒加载：展开分类节点时拉取该分类下的全部需求点
  const loadPointData = (node: any) => new Promise<void>((resolve) => {
    const key = String(node?.key || '');
    if (!key.startsWith('cat:')) { resolve(); return; }
    const [docId, category] = key.slice(4).split('|');
    loadCategoryPoints(Number(docId), category).catch(() => message.error('需求点加载失败')).finally(() => resolve());
  });
  // 服务端搜索：命中点带完整路径；清空搜索回到文档 › 分类 导航树
  const { run: searchRequirementPoints, searching: pointSearching } = useDebouncedSearch<any[] | null>({
    search: async (keyword) => {
      if (!project) return [];
      const { data } = await listRequirementPoints({ project_id: project.id, keyword, limit: 200 });
      return data || [];
    },
    onResult: (rows) => {
      if (!rows) {
        setSearchPointResults(null);
        setTreeExpandedKeys([]);
        return;
      }
      setSearchPointResults(rows);
      const keys = new Set<string>();
      for (const point of rows) {
        keys.add(`doc:${point.requirement_id}`);
        keys.add(`cat:${point.requirement_id}|${point.category || '未分类'}`);
      }
      setTreeExpandedKeys([...keys]);
    },
    // 搜索失败保留现有树
  });

  const legacyRequirementName = editor?.record?.requirement_name && !editor?.record?.requirement_point_id ? editor.record.requirement_name : '';
  // 端来源可见：点级手工标注 > 用例推导 > 未标端（继承的文档端由所在文档节点展示）
  const endpointProvenance = (point: any) => {
    if (Number(point?.explicit_endpoint_id)) return '手工标注';
    if (String(point?.derived_endpoint_ids || '').trim()) return '由用例推导';
    return '需求点未标端';
  };
  const requirementExtra = selectedPointDetail
    ? <span className="collab-requirement-extra">路径：<b>{selectedPointDetail.requirement_name || '未知文档'} › {selectedPointDetail.category || '未分类'}</b> ｜ 端 <b>{selectedPointDetail.endpoint_names || '未标端'}</b>（{endpointProvenance(selectedPointDetail)}） ｜ 已关联 <b>{Number(selectedPointDetail.case_count || 0)}</b> 条用例</span>
    : legacyRequirementName
      ? <span className="collab-requirement-extra">历史数据为文档级关联：<b>{legacyRequirementName}</b>，可补选需求点精确到点</span>
      : undefined;
  // 选中需求点时若任务还没选端，按「显式端优先、用例推导兜底」自动带出
  const onFormValuesChange = (changed: Record<string, any>) => {
    if (!('requirement_point_id' in changed)) return;
    const point = findPointById(changed.requirement_point_id);
    setSelectedPointDetail(point);
    if (!point) return;
    cachePoint(point);
    if (form.getFieldValue('endpoint_id')) return;
    const autoEndpoint = Number(point.explicit_endpoint_id) || Number(String(point.derived_endpoint_ids || '').split(',')[0]) || null;
    if (autoEndpoint) form.setFieldsValue({ endpoint_id: autoEndpoint });
  };

  const openEditor = (type: EditorTarget['type'], record?: any) => {
    form.resetFields();
    const initial = type === 'iteration' ? { status: 'planned' } : type === 'task' ? { task_type: 'development', priority: 'P2', status: 'todo' } : {};
    const merged: any = { ...initial, ...(record || {}) };
    if (merged.start_date) merged.start_date = dayjs(merged.start_date);
    if (merged.end_date) merged.end_date = dayjs(merged.end_date);
    form.setFieldsValue(merged);
    setDefectOptions(record?.defect_id ? [{ value: record.defect_id, label: `${record.defect_no || `#${record.defect_id}`} · ${record.defect_title || ''}` }] : []);
    setSearchPointResults(null);
    // 编辑已有任务时把当前关联点注入缓存并展开到该分类，保证树里能看到已选值
    if (record?.requirement_point_id && record?.requirement_id) {
      const point = {
        id: record.requirement_point_id, title: record.requirement_point_title || `#${record.requirement_point_id}`,
        category: record.requirement_point_category || '未分类', requirement_id: record.requirement_id, requirement_name: record.requirement_name,
        endpoint_names: record.endpoint_name || '', case_count: undefined,
      };
      cachePoint(point);
      setSelectedPointDetail(point);
    } else {
      setSelectedPointDetail(null);
      setTreeExpandedKeys([]);
    }
    setEditor({ type, record });
  };

  const submitEditor = async (values: any) => {
    if (!editor || !project || submitting) return;
    setSubmitting(true);
    try {
      if (editor.type === 'iteration') {
        const payload = {
          project_id: project.id,
          name: values.name,
          status: values.status,
          owner_user_id: values.owner_user_id ?? null,
          start_date: values.start_date ? values.start_date.format('YYYY-MM-DD') : null,
          end_date: values.end_date ? values.end_date.format('YYYY-MM-DD') : null,
        };
        if (editor.record) await updateIteration(editor.record.id, payload);
        else await createIteration(payload);
      } else if (editor.type === 'task') {
        const payload = {
          project_id: project.id,
          title: values.title,
          iteration_id: values.iteration_id ?? null,
          task_type: values.task_type,
          priority: values.priority,
          status: values.status,
          assignee_user_id: values.assignee_user_id ?? null,
          estimate_hours: values.estimate_hours ?? null,
          defect_id: values.defect_id ?? null,
          requirement_point_id: values.requirement_point_id ?? null,
          endpoint_id: values.endpoint_id ?? null,
        };
        if (editor.record?.id) await updateTask(editor.record.id, payload);
        else await createTask(payload);
      } else {
        await createRelease({ project_id: project.id, name: values.name, version_id: values.version_id ?? null, rollback_plan: values.rollback_plan || '' });
      }
      message.success(editor.record ? '已保存' : '已创建');
      setEditor(null);
      await load();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setSubmitting(false);
    }
  };

  const setIterationStatus = async (row: any, status: string) => {
    try { await updateIteration(row.id, { status }); message.success(`迭代已${ITERATION_STATUS[status]?.label || ''}`); await load(); }
    catch { message.error('迭代状态更新失败'); }
  };
  const setTaskStatus = async (row: any, status: string) => {
    try { await updateTask(row.id, { status }); message.success(`任务已转为${TASK_STATUS[status]?.label || status}`); await load(); }
    catch (error: any) { }
  };
  const removeIteration = async (row: any) => {
    try { await deleteIteration(row.id); message.success('迭代已删除'); setDrill(null); await load(); }
    catch (error: any) { }
  };
  const removeTask = async (row: any) => {
    try { await deleteTask(row.id); message.success('任务已删除'); await load(); }
    catch (error: any) { }
  };

  const openGate = async (release: any) => {
    setGateRelease(release);
    setGateBlockers(null);
    if (release.status === 'approved') return;
    setGateLoading(true);
    try { const { data } = await getReleaseGate(release.id); setGateBlockers(data.blockers || {}); }
    catch { message.error('门禁检查失败，请重试'); setGateRelease(null); }
    finally { setGateLoading(false); }
  };
  const approveRelease = async () => {
    if (!gateRelease) return;
    setApproving(true);
    try {
      await requestApproveRelease(gateRelease.id);
      message.success('质量门禁全部通过，发布已确认');
      setGateRelease(null);
      await load();
    } catch (error: any) {
      const blockers = error?.response?.data?.blockers;
      if (blockers) setGateBlockers(blockers);
      // 全局拦截器已弹错；blockers 已入状态面板展示明细
    } finally { setApproving(false); }
  };

  const { run: searchDefects } = useDebouncedSearch<any[]>({
    search: async (keyword) => {
      if (!project) return [];
      const { data } = await searchProjectDefects(project.id, keyword);
      return data.rows || [];
    },
    onResult: (rows) => {
      setDefectOptions((rows || []).map((row: any) => ({ value: row.id, label: `${row.defect_no} · ${row.title}` })));
    },
    // 搜索失败保留现有选项
  });

  if (!project) return <PageFrame title="研发协作"><Empty description="请先选择项目" /></PageFrame>;

  const editorTitle = editor ? `${editor.record ? '编辑' : '新建'}${editor.type === 'iteration' ? '迭代' : editor.type === 'task' ? '研发任务' : '发布计划'}` : '';

  return <PageFrame title="研发协作" actions={<Tooltip title="AI 助手：基于当前页面问答与检索"><Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiOpen(true)} /></Tooltip>}>
    <Tabs items={[
      {
        key: 'iterations',
        label: '迭代',
        children: <WorkspaceSection title={`迭代 · ${iterations.length}`} extra={canWrite ? <Button icon={<PlusOutlined />} onClick={() => openEditor('iteration')}>新建迭代</Button> : undefined}>
          <ResizableTable
            rowKey="id" dataSource={iterations} pagination={false} size="middle"
            onRow={(row: any) => ({ onClick: () => setDrill(row), style: { cursor: 'pointer' } })}
            columns={[
              { title: '迭代', dataIndex: 'name', render: (value: string, row: any) => <a>{value}</a> },
              { title: '状态', dataIndex: 'status', width: 96, render: (value: string) => <Tag color={ITERATION_STATUS[value]?.color}>{ITERATION_STATUS[value]?.label || value}</Tag> },
              { title: '时间范围', width: 200, render: (_: any, row: any) => <span className="muted">{row.start_date || '—'} ~ {row.end_date || '—'}</span> },
              { title: '负责人', dataIndex: 'owner_name', width: 110, render: (value: string) => value || <span className="muted">未指定</span> },
              {
                title: '任务进度', width: 190,
                render: (_: any, row: any) => {
                  const stats = taskStats.get(row.id);
                  if (!stats?.total) return <span className="muted">暂无任务</span>;
                  return <Space size={8}><Progress percent={Math.round((stats.done / stats.total) * 100)} size="small" style={{ width: 88 }} /><span className="mono muted">{stats.done}/{stats.total}</span></Space>;
                },
              },
              { title: '关联缺陷', width: 90, render: (_: any, row: any) => { const count = taskStats.get(row.id)?.defectIds.size || 0; return count ? <span className="mono">{count}</span> : <span className="muted">0</span>; } },
              {
                title: '操作', width: 210, fixed: 'right',
                render: (_: any, row: any) => (
                  <Space size={2} onClick={(event) => event.stopPropagation()}>
                    {canWrite && row.status === 'planned' && <Button size="small" type="link" icon={<PlayCircleOutlined />} onClick={() => void setIterationStatus(row, 'active')}>开始</Button>}
                    {canWrite && row.status === 'active' && <Button size="small" type="link" icon={<CheckOutlined />} onClick={() => void setIterationStatus(row, 'closed')}>结束</Button>}
                    {canWrite && <Tooltip title="编辑迭代"><Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEditor('iteration', row)} /></Tooltip>}
                    {canWrite && <Popconfirm title="删除该迭代？" description="迭代下仍有任务时需先移出或删除任务。" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void removeIteration(row)}><Button size="small" type="text" danger icon={<DeleteOutlined />} /></Popconfirm>}
                  </Space>
                ),
              },
            ]}
            locale={{ emptyText: <Empty description="还没有迭代，点击右上角「新建迭代」开始" style={{ padding: 32 }} /> }}
          />
        </WorkspaceSection>,
      },
      {
        key: 'tasks',
        label: '研发任务',
        children: <WorkspaceSection
          title={`研发任务 · ${filteredTasks.length}`}
          extra={<Space size={8} wrap>
            <Select className="collab-filter-iteration" allowClear placeholder="迭代" options={iterations.map((item) => ({ value: item.id, label: item.name }))} value={taskFilter.iteration} onChange={(value) => setTaskFilter((current) => ({ ...current, iteration: value }))} />
            <Select allowClear placeholder="状态" style={{ width: 110 }} options={Object.entries(TASK_STATUS).map(([value, meta]) => ({ value, label: meta.label }))} value={taskFilter.status} onChange={(value) => setTaskFilter((current) => ({ ...current, status: value }))} />
            <Select allowClear showSearch optionFilterProp="label" placeholder="负责人" style={{ width: 130 }} options={[{ value: 'me', label: '我的任务' }, ...memberOptions]} value={taskFilter.assignee} onChange={(value) => setTaskFilter((current) => ({ ...current, assignee: value }))} />
            <Select allowClear placeholder="适用端" style={{ width: 120 }} options={endpointOptions.map((item) => ({ value: item.id, label: item.name }))} value={taskFilter.endpoint} onChange={(value) => setTaskFilter((current) => ({ ...current, endpoint: value }))} />
            <Button onClick={() => setTaskFilter({})}>重置</Button>
            {canWrite && <Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor('task', taskFilter.iteration ? { iteration_id: taskFilter.iteration } : undefined)}>新建任务</Button>}
          </Space>}
        >
          <div className="collab-summary">
            <span>待办 <b>{taskCounts.todo}</b></span>
            <span>进行中 <b>{taskCounts.in_progress}</b></span>
            <span>已完成 <b>{taskCounts.done}</b></span>
          </div>
          <ResizableTable
            rowKey="id" dataSource={filteredTasks} pagination={false} size="middle"
            columns={[
              { title: '任务', dataIndex: 'title', ellipsis: true, render: (value: string) => <Tooltip title={value}>{value}</Tooltip> },
              { title: '迭代', dataIndex: 'iteration_name', width: 130, render: (value: string) => value || <span className="muted">未归入</span> },
              { title: '类型', dataIndex: 'task_type', width: 76, render: (value: string) => TASK_TYPE_LABEL[value] || value || '—' },
              { title: '优先级', dataIndex: 'priority', width: 76, render: (value: string) => value ? <Tag color={PRIORITY_COLOR[value]}>{value}</Tag> : '—' },
              { title: '状态', dataIndex: 'status', width: 92, render: (value: string) => <Tag color={TASK_STATUS[value]?.color}>{TASK_STATUS[value]?.label || value}</Tag> },
              { title: '负责人', dataIndex: 'assignee_name', width: 100, render: (value: string) => value || <span className="muted">未指派</span> },
              { title: '适用端', dataIndex: 'endpoint_name', width: 100, render: (value: string) => value || <span className="muted">未标端</span> },
              {
                title: '关联', width: 210,
                render: (_: any, row: any) => (
                  <Space size={8}>
                    {row.defect_id ? <Tooltip title={row.defect_title}><a className="mono" onClick={() => navigate(`/defects/${row.defect_id}`)}>{row.defect_no || `#${row.defect_id}`}</a></Tooltip> : null}
                    {row.requirement_point_title
                      ? <Tooltip title={`${row.requirement_name || '未知文档'} › ${row.requirement_point_category || '未分类'} › ${row.requirement_point_title}`}>
                        <span className="muted collab-requirement">{row.requirement_point_category ? `${row.requirement_point_category} › ` : ''}{row.requirement_point_title}</span>
                      </Tooltip>
                      : row.requirement_name
                        ? <Tooltip title={`${row.requirement_name}（文档级关联）`}><span className="muted collab-requirement">{row.requirement_name}</span></Tooltip>
                        : null}
                    {!row.defect_id && !row.requirement_name && !row.requirement_point_title && <span className="muted">—</span>}
                  </Space>
                ),
              },
              { title: '预估工时', width: 90, render: (_: any, row: any) => Number.isFinite(Number(row.estimate_hours)) && row.estimate_hours !== null ? <span className="mono">{row.estimate_hours} h</span> : <span className="muted">—</span> },
              { title: '更新时间', dataIndex: 'updated_at', width: 130, render: (value: string) => <span className="muted">{value?.slice(0, 16) || '—'}</span> },
              {
                title: '操作', width: 170, fixed: 'right',
                render: (_: any, row: any) => (
                  <Space size={2}>
                    {NEXT_TASK_STATUS[row.status] && <Button size="small" type="link" onClick={() => void setTaskStatus(row, NEXT_TASK_STATUS[row.status]!)}>标记{TASK_STATUS[NEXT_TASK_STATUS[row.status]!]?.label}</Button>}
                    {canWrite && <Tooltip title="编辑任务"><Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEditor('task', row)} /></Tooltip>}
                    {canWrite && <Popconfirm title="删除该任务？" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void removeTask(row)}><Button size="small" type="text" danger icon={<DeleteOutlined />} /></Popconfirm>}
                  </Space>
                ),
              },
            ]}
            locale={{ emptyText: <Empty description="没有符合条件的任务" style={{ padding: 32 }} /> }}
          />
        </WorkspaceSection>,
      },
      {
        key: 'releases',
        label: '发布门禁',
        children: <WorkspaceSection title={`发布计划 · ${releases.length}`} extra={canWrite ? <Button icon={<PlusOutlined />} onClick={() => openEditor('release')}>新建发布</Button> : undefined}>
          <ResizableTable
            rowKey="id" dataSource={releases} pagination={false} size="middle"
            columns={[
              { title: '发布', dataIndex: 'name' },
              { title: '关联版本', width: 170, render: (_: any, row: any) => row.version_id ? <a onClick={() => navigate(`/versions/${row.version_id}`)}>{row.version_name || `#${row.version_id}`}</a> : <span className="muted">未关联</span> },
              { title: '状态', dataIndex: 'status', width: 96, render: (value: string) => <Tag color={RELEASE_STATUS[value]?.color}>{RELEASE_STATUS[value]?.label || value}</Tag> },
              { title: '确认人', dataIndex: 'approver_name', width: 110, render: (value: string) => value || <span className="muted">—</span> },
              { title: '确认时间', dataIndex: 'approved_at', width: 140, render: (value: string) => <span className="muted">{value?.slice(0, 16) || '—'}</span> },
              {
                title: '操作', width: 160,
                render: (_: any, row: any) => (
                  <Button size="small" icon={<SafetyCertificateOutlined />} onClick={() => void openGate(row)}>
                    {row.status === 'approved' ? '查看门禁留痕' : '检查并确认'}
                  </Button>
                ),
              },
            ]}
            locale={{ emptyText: <Empty description="还没有发布计划，点击右上角「新建发布」" style={{ padding: 32 }} /> }}
          />
        </WorkspaceSection>,
      },
    ]} />

    <Drawer className="collab-drill-drawer" title={activeDrill ? `迭代 · ${activeDrill.name}` : '迭代'} width={620} open={!!activeDrill} onClose={() => setDrill(null)} destroyOnHidden>
      {activeDrill && (() => {
        const stats = taskStats.get(activeDrill.id) || { total: 0, done: 0, defectIds: new Set<number>() };
        const percent = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
        return <>
          <div className="collab-drill-head">
            <Space size={8} wrap>
              <Tag color={ITERATION_STATUS[activeDrill.status]?.color}>{ITERATION_STATUS[activeDrill.status]?.label || activeDrill.status}</Tag>
              <span className="muted">{activeDrill.start_date || '—'} ~ {activeDrill.end_date || '—'}</span>
              <span className="muted">负责人 {activeDrill.owner_name || '未指定'}</span>
            </Space>
            <Space size={8} wrap>{canWrite && <>
              {activeDrill.status === 'planned' && <Button size="small" icon={<PlayCircleOutlined />} onClick={() => void setIterationStatus(activeDrill, 'active')}>开始迭代</Button>}
              {activeDrill.status === 'active' && <Button size="small" icon={<CheckOutlined />} onClick={() => void setIterationStatus(activeDrill, 'closed')}>结束迭代</Button>}
              <Button size="small" icon={<EditOutlined />} onClick={() => openEditor('iteration', activeDrill)}>编辑</Button>
              <Popconfirm title="删除该迭代？" description="迭代下仍有任务时需先移出或删除任务。" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void removeIteration(activeDrill)}><Button size="small" danger>删除</Button></Popconfirm>
            </>}</Space>
          </div>
          <div className="collab-drill-progress"><Progress percent={percent} size="small" style={{ maxWidth: 260 }} /><span className="muted">已完成 {stats.done}/{stats.total}</span></div>
          <WorkspaceSection title={`迭代任务 · ${drillTasks.length}`} extra={canWrite ? <Button size="small" icon={<PlusOutlined />} onClick={() => openEditor('task', { iteration_id: activeDrill.id })}>添加任务</Button> : undefined}>
            <ResizableTable
              rowKey="id" dataSource={drillTasks} pagination={false} size="small"
              columns={[
                { title: '任务', dataIndex: 'title', ellipsis: true },
                { title: '状态', dataIndex: 'status', width: 92, render: (value: string) => <Tag color={TASK_STATUS[value]?.color}>{TASK_STATUS[value]?.label || value}</Tag> },
                { title: '负责人', dataIndex: 'assignee_name', width: 90, render: (value: string) => value || <span className="muted">未指派</span> },
                { title: '优先级', dataIndex: 'priority', width: 70, render: (value: string) => value ? <Tag color={PRIORITY_COLOR[value]}>{value}</Tag> : '—' },
                {
                  title: '操作', width: 130,
                  render: (_: any, row: any) => (
                    <Space size={2}>
                      {NEXT_TASK_STATUS[row.status] && <Button size="small" type="link" onClick={() => void setTaskStatus(row, NEXT_TASK_STATUS[row.status]!)}>标记{TASK_STATUS[NEXT_TASK_STATUS[row.status]!]?.label}</Button>}
                      {canWrite && <Tooltip title="编辑任务"><Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEditor('task', row)} /></Tooltip>}
                    </Space>
                  ),
                },
              ]}
              locale={{ emptyText: <Empty description="本迭代暂无任务" style={{ padding: 20 }} /> }}
            />
          </WorkspaceSection>
          <WorkspaceSection title={`关联缺陷 · ${drillDefects.length}`}>
            <List
              size="small" dataSource={drillDefects}
              locale={{ emptyText: '本迭代任务未关联缺陷' }}
              renderItem={(item: any) => (
                <List.Item>
                  <a className="mono" onClick={() => navigate(`/defects/${item.id}`)}>{item.defect_no || `#${item.id}`}</a>
                  <span className="collab-defect-title">{item.title}</span>
                </List.Item>
              )}
            />
          </WorkspaceSection>
        </>;
      })()}
    </Drawer>

    <CollaborationEditorModal
      form={form}
      editor={editor}
      editorTitle={editorTitle}
      submitting={submitting}
      memberOptions={memberOptions}
      iterations={iterations}
      versions={versions}
      endpointOptions={endpointOptions}
      defectOptions={defectOptions}
      requirementExtra={requirementExtra}
      pointTreeData={pointTreeData}
      treeExpandedKeys={treeExpandedKeys}
      pointSearching={pointSearching}
      onSearchDefects={searchDefects}
      onSearchRequirementPoints={searchRequirementPoints}
      onLoadPointData={loadPointData}
      onTreeExpand={(keys) => setTreeExpandedKeys(keys)}
      onValuesChange={onFormValuesChange}
      onCancel={() => setEditor(null)}
      onSubmit={submitEditor}
    />

    <CollaborationGateModal
      release={gateRelease}
      snapshot={gateSnapshot}
      blockers={gateBlockers}
      loading={gateLoading}
      approving={approving}
      allPass={gateAllPass}
      onClose={() => setGateRelease(null)}
      onApprove={() => void approveRelease()}
    />

    <AiCaseParseDrawer open={aiOpen} projectId={project.id} onClose={() => setAiOpen(false)} getPageContext={() => ({ page: 'collaboration', iteration_count: iterations.length, task_count: tasks.length, release_count: releases.length })} />
  </PageFrame>;
}
