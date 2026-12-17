import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App as AntApp, AutoComplete, Button, Form, Input, Modal, Select, Space, Spin, Tag, Tooltip, TreeSelect } from 'antd';
import { PlusOutlined, RollbackOutlined, SaveOutlined, SnippetsOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { useNavigate, useParams } from 'react-router-dom';
import {
  fetchEditorMeta, fetchCaseForEdit, fetchCaseScenarios, createProjectEndpoint,
  checkCaseTitle, ensureModulePath, createCase, updateCase,
  linkCaseToScenario, unlinkCaseFromScenario,
} from '../api/caseEditor';
import CaseEditorModals from './CaseEditorModals';
import { useStore } from '../../../entities/session';
import { CASE_STATUS_MAP } from '../../../entities/case';

import { inferEndpointIds, looksLikeStructuredCase, matchEndpointIds, parseCaseText, type PastedCaseFields } from '../../../entities/case';

const TYPE_OPTIONS = ['功能', '接口', '性能', '兼容', '安全'];

/** 新建用例草稿的 localStorage 键：防会话过期/误关闭丢内容。 */
const CASE_EDITOR_DRAFT_KEY = 'tcm_case_editor_draft';

export default function CaseEditorPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { project, user } = useStore();
  const canWrite = ['admin', 'member'].includes(user?.role || '');
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [modules, setModules] = useState<any[]>([]);
  const [moduleNames, setModuleNames] = useState(['', '', '']);
  const [reqTree, setReqTree] = useState<any[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [scenarios, setScenarios] = useState<any[]>([]);
  const [linkedScenarioIds, setLinkedScenarioIds] = useState<number[]>([]);
  // 加载/上次保存时的关联集合，用于判断用户是否真的改过关联，避免每次保存都发多余的请求
  const linkedScenarioIdsRef = useRef<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [endpointOptions, setEndpointOptions] = useState<Array<{ id: number; name: string }>>([]);
  const [creatingEndpoint, setCreatingEndpoint] = useState(false);
  const [newEndpointName, setNewEndpointName] = useState('');
  const level1ConfirmedRef = useRef(false);
  const titleDupConfirmedRef = useRef(false);
  const [savedId, setSavedId] = useState<number | null>(id ? Number(id) : null);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [aiInitialText, setAiInitialText] = useState('');
  const [pasteDraft, setPasteDraft] = useState('');
  const [aiParseOpen, setAiParseOpen] = useState(false);

  useEffect(() => {
    if (!project?.id) { setLoading(false); return; }
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const meta = await fetchEditorMeta(project.id);
        if (!active) return;
        setModules(meta.modules || []);
        setEndpointOptions(meta.dimensions?.endpoints || []);
        setScenarios(meta.scenarios || []);
        setTags(meta.tags || []);
        const byReq = new Map<number, { name: string; children: any[] }>();
        for (const point of meta.requirementPoints || []) {
          if (!byReq.has(point.requirement_id)) byReq.set(point.requirement_id, { name: point.requirement_name, children: [] });
          byReq.get(point.requirement_id)!.children.push({ title: point.title, value: point.id });
        }
        setReqTree([...byReq.values()].map((req) => ({ title: req.name, value: `req_${req.name}`, disabled: true, selectable: false, children: req.children })));
        if (isEdit) {
          const [detail, linked] = await Promise.all([fetchCaseForEdit(id as string), fetchCaseScenarios(id as string)]);
          if (!active) return;
          const linkedIds = (linked || []).map((item: any) => Number(item.id)).filter(Boolean);
          setLinkedScenarioIds(linkedIds);
          linkedScenarioIdsRef.current = linkedIds;
          setModuleNames([detail.module1_name || '', detail.module2_name || '', detail.module3_name || '']);
          // 选择器只下发启用端；用例已挂的停用端要补进选项，避免回显成裸 id
          const attached = (detail.endpoints || []) as Array<{ id: number; name: string }>;
          if (attached.length) {
            setEndpointOptions((prev) => {
              const known = new Set(prev.map((e) => e.id));
              const extra = attached.filter((e) => !known.has(Number(e.id))).map((e) => ({ id: Number(e.id), name: String(e.name) }));
              return extra.length ? [...prev, ...extra] : prev;
            });
          }
          form.setFieldsValue({ ...detail, id: Number(id), tags: Array.isArray(detail.tags) ? detail.tags : [], steps: (detail.steps || []).join('\n'), endpoint_ids: (detail.endpoints || []).map((e: any) => e.id) });
        } else {
          form.setFieldsValue({ priority: 'P2', type: '功能', status: 'active', author: user?.display_name || user?.username || '', endpoint_ids: [] });
          // 新建模式恢复未保存草稿：会话过期跳登录后再回来，正在写的内容不丢（对齐缺陷新建页草稿机制）
          try {
            const draft = JSON.parse(localStorage.getItem(CASE_EDITOR_DRAFT_KEY) || 'null');
            if (draft && typeof draft === 'object' && Object.keys(draft).length) form.setFieldsValue(draft);
          } catch { /* 草稿损坏则忽略 */ }
        }
      } catch (error: any) {
        /* 全局拦截器已弹错 */
      } finally { if (active) setLoading(false); }
    };
    void load();
    return () => { active = false; };
  }, [project?.id, id, isEdit]);

  // 新建模式草稿持久化：表单变化防抖 800ms 落 localStorage；保存成功或离开编辑模式即清除
  useEffect(() => {
    if (isEdit || loading) return;
    const timer = setTimeout(() => {
      try {
        const values = form.getFieldsValue();
        const meaningful = Object.entries(values || {}).some(([, value]) => Array.isArray(value) ? value.length : Boolean(value) && value !== 'active' && value !== 'P2');
        if (meaningful) localStorage.setItem(CASE_EDITOR_DRAFT_KEY, JSON.stringify(values));
      } catch { /* 序列化失败忽略 */ }
    }, 800);
    return () => clearTimeout(timer);
  }, [isEdit, loading, form, moduleNames, linkedScenarioIds]);

  useEffect(() => {
    if (!isEdit) return;
    try { localStorage.removeItem(CASE_EDITOR_DRAFT_KEY); } catch { /* 忽略 */ }
  }, [isEdit]);

  const createEndpointInline = async () => {
    const name = newEndpointName.trim();
    if (!name || !project) return;
    try {
      const data = await createProjectEndpoint(project.id, name);
      const endpointId = Number(data.id);
      setEndpointOptions((prev) => [...prev, { id: endpointId, name }]);
      form.setFieldValue('endpoint_ids', [...(form.getFieldValue('endpoint_ids') || []), endpointId]);
      setCreatingEndpoint(false);
      setNewEndpointName('');
      message.success(`已创建端「${name}」并勾选`);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const moduleOptions = useMemo(() => {
    const top = modules.filter((item) => !item.parent_id);
    const first = top.find((item) => item.name.toLowerCase() === moduleNames[0].trim().toLowerCase());
    const second = first ? modules.find((item) => item.parent_id === first.id && item.name.toLowerCase() === moduleNames[1].trim().toLowerCase()) : null;
    return [
      top,
      first ? modules.filter((item) => item.parent_id === first.id) : [],
      second ? modules.filter((item) => item.parent_id === second.id) : [],
    ].map((items) => items.map((item) => ({ value: item.name, label: `${item.name}${item.code ? ` · ${item.code}` : ''}` })));
  }, [modules, moduleNames]);
  const setModuleName = (level: number, value: string) => setModuleNames((current) => current.map((name, index) => index < level ? name : index === level ? value : ''));

  /** 回填解析结果；返回显式写了「涉及端」但没匹配到项目端选项的端名，供上层提示。 */
  const fillFromParsed = (fields: PastedCaseFields) => {
    const custom: any = { ...(form.getFieldValue('custom') || {}) };
    if (fields.testData) custom.test_data = fields.testData;
    if (fields.remark) custom.remark = fields.remark;
    // 涉及端三级信号：显式标签匹配 > 标题/模块反向推断（仅字段为空时）> 未匹配不动字段
    const explicitIds = fields.endpoints?.length ? matchEndpointIds(fields.endpoints, endpointOptions) : [];
    let endpointIds = explicitIds;
    if (!explicitIds.length && !fields.endpoints?.length && !(form.getFieldValue('endpoint_ids') || []).length) {
      endpointIds = inferEndpointIds([fields.title, fields.modulePath].filter(Boolean).join(' '), endpointOptions);
    }
    const unmatchedEndpoints = fields.endpoints?.length && !explicitIds.length ? fields.endpoints : [];
    form.setFieldsValue({
      ...(fields.title ? { title: fields.title } : {}),
      ...(fields.external_id ? { external_id: fields.external_id } : {}),
      ...(fields.priority ? { priority: fields.priority } : {}),
      ...(fields.type ? { type: fields.type } : {}),
      ...(fields.author ? { author: fields.author } : {}),
      ...(endpointIds.length ? { endpoint_ids: endpointIds } : {}),
      ...(fields.tags?.length ? { tags: fields.tags.slice(0, 3) } : {}),
      ...(fields.precondition ? { precondition: fields.precondition } : {}),
      ...(fields.steps ? { steps: fields.steps } : {}),
      ...(fields.expected ? { expected: fields.expected } : {}),
      custom,
    });
    if (fields.modulePath) setModuleNames(fields.modulePath.split(/\s*[>＞/／]\s*/).filter(Boolean).slice(0, 3));
    return { unmatchedEndpoints };
  };

  const warnUnmatchedEndpoints = (names: string[]) => {
    if (names.length) message.warning(`涉及端「${names.join('、')}」未匹配到项目端选项，请在下拉中手动选择或新建`);
  };

  const tryFillPasted = (text: string) => {
    const parsed = parseCaseText(text);
    if (!parsed.heading && parsed.matched.length < 2) return false;
    const { unmatchedEndpoints } = fillFromParsed(parsed.fields);
    // 涉及端没匹配上时不计入「已填充」，避免提示成功但字段仍是空的
    const filledLabels = unmatchedEndpoints.length ? parsed.matched.filter((label) => label !== '涉及端') : parsed.matched;
    message.success(filledLabels.length ? `已识别并填充：${filledLabels.join('、')}` : '已识别用例结构');
    warnUnmatchedEndpoints(unmatchedEndpoints);
    return true;
  };

  // 页面级粘贴识别：粘贴结构化用例文本时自动拦截回填，普通粘贴不受影响。
  useEffect(() => {
    if (pasteModalOpen || aiParseOpen) return;
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text || !looksLikeStructuredCase(text)) return;
      event.preventDefault();
      tryFillPasted(text);
    };
    document.addEventListener('paste', onPaste, true);
    return () => document.removeEventListener('paste', onPaste, true);
  }, [pasteModalOpen, aiParseOpen]);

  // AI 助手每次发送时快照表单，服务端注入为页面上下文：Agent 感知页面内容并默认回填而非直接写库。
  const getAiPageContext = () => {
    const values = form.getFieldsValue();
    const pick = (value: unknown) => {
      const text = String(value ?? '').trim();
      return text || undefined;
    };
    return {
      page: isEdit ? 'case_edit' : 'case_new',
      case_id: isEdit ? Number(id) : undefined,
      form: {
        title: pick(values.title),
        external_id: pick(values.external_id),
        priority: pick(values.priority),
        type: pick(values.type),
        status: pick(values.status),
        precondition: pick(values.precondition),
        steps: pick(values.steps),
        expected: pick(values.expected),
        tags: Array.isArray(values.tags) && values.tags.length ? values.tags : undefined,
      },
      module_path: moduleNames.map((name) => name.trim()).filter(Boolean).join(' > ') || undefined,
      endpoints: endpointOptions.map((option) => option.name),
      requirement_point_id: values.requirement_point_id || undefined,
    };
  };

  const openPasteModal = async () => {
    setPasteDraft('');
    setPasteModalOpen(true);
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) setPasteDraft(text);
    } catch { /* 无剪贴板权限时在弹窗中手动粘贴 */ }
  };

  const localFillFromModal = () => {
    if (tryFillPasted(pasteDraft)) setPasteModalOpen(false);
    else message.warning('未能识别出用例结构，请检查文本格式，或点击右上角 AI 助手用智能体解析');
  };

  // AI 识别：全字段解析，语句不通顺时做客观的通顺化调整后整体回填
  const aiFillFromModal = () => {
    setAiInitialText(pasteDraft);
    setPasteModalOpen(false);
    setAiParseOpen(true);
  };

  const onSave = async (values: any, runAfter = false) => {
    setErrors([]);
    setSaving(true);
    try {
      const names = moduleNames.map((name) => name.trim()).filter(Boolean);
      if (names.length > 1 && !names[0]) { message.warning('请先填写一级模块'); return; }
      if (names.length > 2 && !names[1]) { message.warning('请先填写二级模块'); return; }
      // 保存前查重：同名命中 / 内容高度相似（标题不同）都弹窗确认（只提醒不拦截），确认后带标记重入跳过复查；编辑排除自身，查重失败静默放行
      if (!titleDupConfirmedRef.current) {
        let duplicate: any = null;
        let similar: any = null;
        try {
          const data = await checkCaseTitle({
            project_id: project?.id,
            title: values.title,
            exclude_id: savedId || undefined,
            precondition: values.precondition,
            steps: values.steps,
            expected: values.expected,
          });
          duplicate = data?.duplicate || null;
          similar = duplicate ? null : data?.similar || null;
        } catch {
          duplicate = null;
          similar = null;
        }
        if (duplicate) {
          setSaving(false);
          Modal.confirm({
            title: '库内已存在同名用例',
            content: `「${duplicate.title}」已存在于模块「${duplicate.module || '未分类'}」${duplicate.external_id ? `（编号 ${duplicate.external_id}）` : ''}。仍要保存为同名用例吗？`,
            okText: '仍要保存',
            cancelText: '返回修改',
            onOk: () => { titleDupConfirmedRef.current = true; void onSave(values, runAfter); },
          });
          return;
        }
        if (similar) {
          setSaving(false);
          Modal.confirm({
            title: '库内存在内容相似的用例',
            content: `「${similar.title}」与当前用例内容高度相似（相似度 ${Math.round(Number(similar.similarity) * 100)}%），位于模块「${similar.module || '未分类'}」，但标题不同。仍要保存吗？`,
            okText: '仍要保存',
            cancelText: '返回修改',
            onOk: () => { titleDupConfirmedRef.current = true; void onSave(values, runAfter); },
          });
          return;
        }
      }
      titleDupConfirmedRef.current = false;
      // 软提醒：一级模块建议为端名或「公共能力」，非标准值需二次确认（防止模块树被自由输入写乱）
      if (names.length && !level1ConfirmedRef.current && !endpointOptions.some((e) => e.name === names[0])) {
        setSaving(false);
        Modal.confirm({
          title: `「${names[0]}」不是标准端级模块`,
          content: '一级模块建议使用端名（门店 Web 端 / 用户端 / 员工端 / 运营管理端）或「公共能力」。确认要创建该模块吗？',
          okText: '确认创建',
          cancelText: '返回修改',
          onOk: () => { level1ConfirmedRef.current = true; void onSave(values, runAfter); },
        });
        return;
      }
      level1ConfirmedRef.current = false;
      let moduleId: number | null = null;
      if (names.length) {
        const data = await ensureModulePath(project?.id as number, names);
        moduleId = data.module_id || null;
      }
      const caseValues = { ...values, module_id: moduleId, steps: String(values.steps || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean), custom: values.custom || {} };
      delete caseValues.id;
      delete caseValues.moduleNames;
      let caseId = savedId;
      if (caseId) await updateCase(caseId, caseValues);
      else { const data = await createCase({ ...caseValues, project_id: project?.id }); caseId = Number(data.id); setSavedId(caseId); }
      // 场景软链接同步：只对真正变化的部分发请求（新增逐个 POST，移除逐个 DELETE）
      const previous = new Set(linkedScenarioIdsRef.current);
      const next = new Set(linkedScenarioIds);
      for (const scenarioId of next) {
        if (!previous.has(scenarioId)) await linkCaseToScenario(scenarioId, caseId);
      }
      for (const scenarioId of previous) {
        if (!next.has(scenarioId)) await unlinkCaseFromScenario(scenarioId, caseId);
      }
      linkedScenarioIdsRef.current = linkedScenarioIds;
      // 保存成功即清草稿：内容已落库，草稿完成使命
      try { localStorage.removeItem(CASE_EDITOR_DRAFT_KEY); } catch { /* 忽略 */ }
      if (!runAfter) message.success(isEdit ? '用例已保存' : '用例已创建');
      navigate(isEdit ? `/cases/${caseId}` : '/cases');
    } catch (error: any) { }
    finally { setSaving(false); }
  };

  if (!project) return <div className="case-editor-empty"><Alert type="warning" message="请先选择项目" action={<Button onClick={() => navigate('/cases')}>返回用例库</Button>} /></div>;
  if (loading) return <div className="case-editor-loading"><Spin size="large" /></div>;

  return <div className="page-shell case-editor-page">
    <header className="page-header case-editor-header">
      <div className="case-editor-heading"><Tooltip title="返回用例库"><Button type="text" icon={<RollbackOutlined />} aria-label="返回用例库" onClick={() => navigate('/cases')} /></Tooltip><div><h1>{isEdit ? '编辑用例' : '新建用例'}</h1>{isEdit && <span>{`用例 #${id}`}</span>}</div></div>
      <Space wrap><Button icon={<SnippetsOutlined />} onClick={() => void openPasteModal()}>粘贴识别</Button><Button onClick={() => navigate('/cases')}>取消</Button><Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void form.submit()}>保存并关闭</Button><Tooltip title="AI 助手：粘贴用例文本识别回填，或直接对话"><Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiParseOpen(true)} /></Tooltip></Space>
    </header>
    <div className="case-editor-body">
      <main className="case-editor-main">
        {errors.length > 0 && <Alert type="error" showIcon message="请修正以下问题" description={<ul>{errors.map((error) => <li key={error}>{error}</li>)}</ul>} closable onClose={() => setErrors([])} />}
        <Form form={form} layout="vertical" onFinish={(values) => onSave(values)}>
          <section id="basic" className="case-editor-section"><div className="case-editor-section-title"><h2>基础信息</h2></div><div className="case-editor-grid-2"><Form.Item name="title" label="标题" rules={[{ required: true, message: '请输入用例标题' }]}><Input placeholder="例如：用户登录成功" /></Form.Item><Form.Item name="external_id" label="用例编号"><Input placeholder="留空自动生成" /></Form.Item><Form.Item label="所属模块"><div className="new-case-module-grid case-editor-module-grid">{[0, 1, 2].map((level) => <AutoComplete key={level} value={moduleNames[level]} options={moduleOptions[level]} disabled={level > 0 && !moduleNames[level - 1].trim()} onChange={(value) => setModuleName(level, value)} onSelect={(value) => setModuleName(level, value)} filterOption={(input, option) => String(option?.label || '').toLowerCase().includes(input.toLowerCase())} placeholder={['一级模块', '二级模块', '三级模块'][level]} />)}</div></Form.Item><Form.Item name="requirement_point_id" label="关联需求点"><TreeSelect allowClear showSearch treeNodeFilterProp="title" treeData={reqTree} placeholder="选择需求点" /></Form.Item></div><div className="case-editor-grid-3"><Form.Item name="priority" label="优先级"><Select options={['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }))} /></Form.Item><Form.Item name="type" label="类型"><Select options={TYPE_OPTIONS.map((value) => ({ value, label: value }))} /></Form.Item><Form.Item name="status" label="状态"><Select options={Object.entries(CASE_STATUS_MAP).map(([value, label]) => ({ value, label }))} /></Form.Item></div><Form.Item name="tags" label="标签"><Select mode="tags" showSearch optionFilterProp="label" maxCount={3} tokenSeparators={[',', '，']} options={tags.map((tag) => ({ value: tag, label: tag }))} onChange={(values) => form.setFieldValue('tags', values.slice(0, 3))} /></Form.Item></section>
          <section id="manual" className="case-editor-section"><div className="case-editor-section-title"><h2>手工测试设计</h2></div><Form.Item name="precondition" label="前置条件"><Input.TextArea rows={3} /></Form.Item><Form.Item name="steps" label="测试步骤"><Input.TextArea rows={8} placeholder="每行填写一个测试步骤" /></Form.Item><Form.Item name="expected" label="预期结果"><Input.TextArea rows={5} placeholder={'按步骤分组填写（推荐）：\n步骤1预期：\n- 页面进入列表页且无报错\n步骤2预期：\n- 空态占位展示，不出现空白页'} /></Form.Item><Form.Item name={['custom', 'test_data']} label="测试数据"><Input.TextArea rows={4} placeholder="账号、密码、参数或环境数据" /></Form.Item><Form.Item name={['custom', 'remark']} label="备注"><Input.TextArea rows={3} /></Form.Item></section>
          <section id="automation" className="case-editor-section"><div className="case-editor-section-title"><h2>自动化关联</h2></div><Form.Item label="关联场景"><Select mode="multiple" allowClear showSearch value={linkedScenarioIds} onChange={(values) => setLinkedScenarioIds(values || [])} placeholder="选择要关联的自动化场景（可多选）" options={scenarios.filter((scenario: any) => scenario.status === 'active').map((scenario: any) => ({ value: scenario.id, label: `${scenario.name} · ${(scenario.format === 'steps' ? '步骤' : scenario.format === 'script' ? '脚本' : '接口')} · v${scenario.revision_no || 0}` }))} /></Form.Item></section>
          <section id="ownership" className="case-editor-section"><div className="case-editor-section-title"><h2>责任信息</h2></div><Form.Item name="author" label="负责人"><Input /></Form.Item><Form.Item name="endpoint_ids" label="涉及端"><Select mode="multiple" allowClear placeholder="多选=每个端各执行一次；只选公共能力=服务端验证；留空=跨端链路单次执行" options={endpointOptions.map((e) => ({ value: e.id, label: e.name }))} dropdownRender={(menu) => (<><div onMouseDown={(e) => e.preventDefault()}>{menu}</div>{canWrite && (<div style={{ padding: 8, borderTop: '1px solid #f0f0f0' }} onMouseDown={(e) => e.preventDefault()}>{creatingEndpoint ? (<Space.Compact style={{ width: '100%' }}><Input size="small" autoFocus value={newEndpointName} onChange={(e) => setNewEndpointName(e.target.value)} placeholder="端名称，如：小程序端" onPressEnter={() => void createEndpointInline()} /><Button size="small" type="primary" onClick={() => void createEndpointInline()}>创建</Button></Space.Compact>) : (<Button size="small" type="text" icon={<PlusOutlined />} style={{ width: '100%' }} onClick={() => setCreatingEndpoint(true)}>新建端</Button>)}</div>)}</>)} /></Form.Item></section>
        </Form>
      </main>
      <aside className="case-editor-sidebar"><div className="case-editor-sticky"><div className="case-editor-side-title">编辑导航</div><a href="#basic">基础信息</a><a href="#manual">手工测试设计</a><a href="#automation">自动化关联</a><a href="#ownership">责任信息</a><div className="case-editor-side-divider" /><div className="case-editor-side-title">当前状态</div><Tag color={linkedScenarioIds.length ? 'blue' : 'default'}>{linkedScenarioIds.length ? `已关联 ${linkedScenarioIds.length} 个场景` : '未关联自动化场景'}</Tag></div></aside>
    </div>
    <CaseEditorModals
      projectId={project.id}
      pasteModalOpen={pasteModalOpen}
      pasteDraft={pasteDraft}
      aiParseOpen={aiParseOpen}
      aiInitialText={aiInitialText}
      onPasteDraftChange={setPasteDraft}
      onPasteClose={() => setPasteModalOpen(false)}
      onLocalFill={localFillFromModal}
      onAiFill={aiFillFromModal}
      onAiClose={() => setAiParseOpen(false)}
      onAiApply={(fields) => { const { unmatchedEndpoints } = fillFromParsed(fields); message.success('已将 AI 识别结果填充到表单'); warnUnmatchedEndpoints(unmatchedEndpoints); }}
      getPageContext={getAiPageContext}
    />
  </div>;
}
