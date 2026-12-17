import { useEffect, useMemo, useState } from 'react';
import { Alert, App as AntApp, AutoComplete, Breadcrumb, Button, Card, DatePicker, Divider, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Tooltip, Upload } from 'antd';
import { DeleteOutlined, RollbackOutlined, SaveOutlined, SnippetsOutlined, UploadOutlined } from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { errorText } from '../../../shared/lib/errorText';
import { useAttachmentUpload } from '../../../shared/lib/useAttachmentUpload';
import { useStore } from '../../../entities/session';
import { isSystemAdmin } from '../../../shared/lib/permissions';
import { PageFrame } from '../../../shared/ui';
import DefectCreateModals from './DefectCreateModals';
import { useDefectModules } from '../model/useDefectModules';
import {
  fetchDefectDraftFromExecution,
  findDuplicateDefects,
  saveDefectTemplate,
  deleteDefectTemplate,
  ensureModulePath,
  submitDefect,
} from '../api/createClient';
import { BROWSER_OPTIONS, createDefectPayload, CustomFieldDefinition, DEVICE_OPTIONS, DefectFormValues, DefectMeta, evidenceFormValues, fetchDefectMeta, looksLikeStructuredDefect, OS_OPTIONS, parseDefectText, SEVERITY_LABEL, TYPE_LABEL, withLegacyOption, type PastedDefectFields } from '../../../entities/defect';

const DRAFT_PREFIX = 'tcm_defect_draft';
const EMPTY_META: DefectMeta = { users: [], versions: [], modules: [], templates: [], resolution_types: [], status_flow: {} };
const DEFAULT_VALUES = { severity: 'medium', priority: 'P2', defect_type: 'functional' };

function draftKey(projectId: number) { return `${DRAFT_PREFIX}:${projectId}`; }

export default function DefectCreatePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { project, user } = useStore();
  const { message, modal } = AntApp.useApp();
  const [form] = Form.useForm<DefectFormValues>();
  const [meta, setMeta] = useState<DefectMeta>(EMPTY_META);
  const { items: attachments, upload: uploadAttachmentFile, retry: retryAttachment, remove: removeAttachment, reset: resetAttachments, clear: clearAttachments } = useAttachmentUpload({ onError: (error) => message.error(error?.message || '附件上传失败') });
  const [duplicates, setDuplicates] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [draftState, setDraftState] = useState<'saved' | 'saving' | 'failed'>('saved');
  const [executionContext, setExecutionContext] = useState<any>(null);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const [aiParseOpen, setAiParseOpen] = useState(false);
  const [aiInitialText, setAiInitialText] = useState('');
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(null);
  const [templateModal, setTemplateModal] = useState({ open: false, name: '' });
  const [savingTemplate, setSavingTemplate] = useState(false);
  const executionId = searchParams.get('execution_id');
  const { moduleTree, moduleNames, setModuleNames, moduleOptions, setModuleName, level1ConfirmedRef } = useDefectModules(project?.id, executionContext);

  const users = useMemo(() => meta.users.map((item) => ({ value: item.id, label: item.display_name || item.username || `用户 #${item.id}` })), [meta.users]);
  const versions = useMemo(() => meta.versions.map((item) => ({ value: item.id, label: item.name })), [meta.versions]);
  const selectedOs = Form.useWatch('os', form);
  const selectedBrowser = Form.useWatch('browser', form);
  const selectedDevice = Form.useWatch('device', form);

  useEffect(() => {
    if (!project) return;
    void fetchDefectMeta(project.id).then(setMeta).catch(() => message.error('缺陷元数据加载失败'));
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey(project.id)) || 'null');
      if (draft?.values) {
        form.setFieldsValue({ ...DEFAULT_VALUES, ...draft.values });
        setModuleNames(draft.moduleNames || ['', '', '']);
        resetAttachments(draft.attachments || []);
      } else form.setFieldsValue(DEFAULT_VALUES);
    } catch { form.setFieldsValue(DEFAULT_VALUES); }
  }, [form, message, project?.id]);

  useEffect(() => {
    if (!project || !executionId) return;
    fetchDefectDraftFromExecution(executionId).then((data) => {
      setExecutionContext(data);
      form.setFieldsValue({ ...DEFAULT_VALUES, ...data, ...evidenceFormValues(data.snapshot) });
      resetAttachments(data.snapshot?.attachments || []);
    }).catch(() => {});
  }, [executionId, form, message, project?.id]);

  useEffect(() => {
    if (!project) return;
    const saveDraft = () => {
      setDraftState('saving');
      try {
        localStorage.setItem(draftKey(project.id), JSON.stringify({ values: form.getFieldsValue(), moduleNames, attachments: attachments.filter((item) => item.stored_name), updatedAt: Date.now() }));
        setDraftState('saved');
      } catch { setDraftState('failed'); }
    };
    const timer = window.setInterval(saveDraft, 1500);
    return () => window.clearInterval(timer);
  }, [attachments, form, moduleNames, project?.id]);

  const checkDuplicates = async (title: string) => {
    if (!project || title.trim().length < 2) return setDuplicates([]);
    try {
      const data = await findDuplicateDefects(project.id, title.trim());
      setDuplicates(data.rows || []);
    } catch { setDuplicates([]); }
  };

  const applyTemplate = (templateId?: number) => {
    setSelectedTemplateId(templateId ?? null);
    const template = meta.templates.find((item) => item.id === templateId);
    if (!template) return;
    const fields = template.fields || {};
    // 模板切换决定动态字段集：切换后清掉不属于新模板的自定义字段旧值，防止串模板脏数据
    const nextDefinitions = template.custom_fields || [];
    const nextKeys = new Set(nextDefinitions.map((item) => item.key));
    const previousCustom = ((form.getFieldsValue() as any).custom_fields || {}) as Record<string, unknown>;
    const templateCustom = ((fields as Record<string, unknown>).custom_fields || {}) as Record<string, unknown>;
    // 模板 fields 里存的 custom_fields 值优先（同 key 覆盖旧值），旧值仅保留属于新模板定义的 key
    const mergedCustom: Record<string, unknown> = { ...Object.fromEntries(Object.entries(previousCustom).filter(([key]) => nextKeys.has(key))), ...templateCustom };
    const { custom_fields: _omitCustom, ...restFields } = fields as Record<string, unknown>;
    form.setFieldsValue({ ...restFields, custom_fields: mergedCustom, defect_type: template.defect_type || String(restFields.defect_type || 'functional'), labels: Array.isArray(restFields.labels) ? restFields.labels.join(', ') : String(restFields.labels || '') } as any);
  };

  /** 当前模板的自定义字段定义；未选模板时取所有模板定义的并集（同一 key 只留一次）。 */
  const activeCustomFields: CustomFieldDefinition[] = (() => {
    const template = meta.templates.find((item) => item.id === selectedTemplateId);
    if (template) return template.custom_fields || [];
    const seen = new Set<string>();
    const merged: CustomFieldDefinition[] = [];
    for (const item of meta.templates) {
      for (const field of item.custom_fields || []) {
        if (seen.has(field.key)) continue;
        seen.add(field.key);
        merged.push(field);
      }
    }
    return merged;
  })();

  /** 把当前表单存为项目缺陷模板（标题/描述按缺陷各不相同，不入模板） */
  const saveAsTemplate = async () => {
    if (savingTemplate) return;
    const name = templateModal.name.trim();
    if (!project || !name) { message.warning('请填写模板名称'); return; }
    const values = form.getFieldsValue();
    // 扩展字段一并入模板：应用模板时 setFieldsValue 按 custom_fields.{key} 回填，避免静默丢弃
    const customFields = Object.fromEntries(Object.entries((values as any).custom_fields || {}).filter(([, value]) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length)));
    const fields = Object.fromEntries(Object.entries({
      severity: values.severity, priority: values.priority, defect_type: values.defect_type,
      module_id: values.module_id, environment: values.environment, os: values.os, browser: values.browser,
      device: values.device, build_version: values.build_version, precondition: values.precondition,
      test_data: values.test_data, steps: values.steps, expected: values.expected, actual: values.actual,
      remark: values.remark, labels: values.labels, assignee_user_id: values.assignee_user_id, verifier_user_id: values.verifier_user_id,
      ...(Object.keys(customFields).length ? { custom_fields: customFields } : {}),
    }).filter(([, value]) => value !== undefined && value !== null && value !== ''));
    if (!Object.keys(fields).length) { message.warning('表单还没有可复用的内容，先填写环境、步骤等字段'); return; }
    setSavingTemplate(true);
    try {
      await saveDefectTemplate(project.id, { name, defect_type: values.defect_type || null, fields });
      message.success('模板已保存');
      setTemplateModal({ open: false, name: '' });
      setMeta(await fetchDefectMeta(project.id));
    } catch (error: any) {
      // 透传服务端原因（如模板重名 400）；避免与全局拦截器文案混叠时丢具体原因
      message.error(errorText(error, '模板保存失败'));
    } finally {
      setSavingTemplate(false);
    }
  };

  const deleteTemplate = async (id: number) => {
    if (!project) return;
    try {
      await deleteDefectTemplate(id);
      message.success('模板已删除');
      setSelectedTemplateId(null);
      setMeta(await fetchDefectMeta(project.id));
    } catch (error: any) {
      message.error(errorText(error, '模板删除失败'));
    }
  };

  /* ---------- 粘贴识别回填：机制与新建用例页一致，纯本地解析零请求 ---------- */

  const nameId = (list: any[], name?: string): number | undefined => {
    const key = (name || '').trim();
    if (!key) return undefined;
    const labelOf = (item: any) => String(item.label ?? item.display_name ?? item.name ?? item.username ?? '');
    const hit = list.find((item) => {
      const label = labelOf(item);
      return label === key || (key.length >= 2 && (label.includes(key) || key.includes(label)));
    });
    return hit ? Number(hit.id ?? hit.value) : undefined;
  };

  const fillFromParsed = (fields: PastedDefectFields) => {
    form.setFieldsValue({
      ...(fields.title ? { title: fields.title } : {}),
      ...(fields.description ? { description: fields.description } : {}),
      ...(fields.severity ? { severity: fields.severity } : {}),
      ...(fields.priority ? { priority: fields.priority } : {}),
      ...(fields.defect_type ? { defect_type: fields.defect_type } : {}),
      ...(nameId(meta.users, fields.assignee) ? { assignee_user_id: nameId(meta.users, fields.assignee) } : {}),
      ...(nameId(meta.users, fields.verifier) ? { verifier_user_id: nameId(meta.users, fields.verifier) } : {}),
      ...(nameId(versions, fields.found_in_version) ? { found_in_version_id: nameId(versions, fields.found_in_version) } : {}),
      ...(fields.labels?.length ? { labels: fields.labels.join(', ') } : {}),
      ...(fields.environment ? { environment: fields.environment } : {}),
      ...(fields.os ? { os: fields.os } : {}),
      ...(fields.browser ? { browser: fields.browser } : {}),
      ...(fields.device ? { device: fields.device } : {}),
      ...(fields.build_version ? { build_version: fields.build_version } : {}),
      ...(fields.precondition ? { precondition: fields.precondition } : {}),
      ...(fields.test_data ? { test_data: fields.test_data } : {}),
      ...(fields.steps ? { steps: fields.steps } : {}),
      ...(fields.expected ? { expected: fields.expected } : {}),
      ...(fields.actual ? { actual: fields.actual } : {}),
      ...(fields.remark ? { remark: fields.remark } : {}),
    } as Partial<DefectFormValues>);
    if (fields.module) setModuleNames(fields.module.split(/\s*[>＞/／]\s*/).filter(Boolean).slice(0, 3));
    if (fields.title) void checkDuplicates(fields.title);
  };

  const tryFillPasted = (text: string) => {
    const parsed = parseDefectText(text);
    if (!parsed.heading && parsed.matched.length < 2) return false;
    fillFromParsed(parsed.fields);
    message.success(`已识别并填充：${parsed.matched.join('、')}`);
    return true;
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
    else message.warning('未能识别出缺陷结构，请检查文本格式（需含「缺陷标题」等标签或至少命中 2 个字段）');
  };

  // AI 识别：全字段解析后走同一个 fillFromParsed 回填
  const aiFillFromModal = () => {
    setAiInitialText(pasteDraft);
    setPasteModalOpen(false);
    setAiParseOpen(true);
  };

  const getAiPageContext = () => {
    const values = form.getFieldsValue();
    const pick = (value: unknown) => {
      const text = String(value ?? '').trim();
      return text || undefined;
    };
    return {
      page: 'defect_new',
      form: {
        title: pick(values.title),
        description: pick(values.description),
        severity: pick(values.severity),
        priority: pick(values.priority),
        defect_type: pick(values.defect_type),
        precondition: pick(values.precondition),
        steps: pick(values.steps),
        expected: pick(values.expected),
        actual: pick(values.actual),
        environment: pick(values.environment),
        labels: pick(values.labels),
      },
      module_path: moduleNames.map((name) => name.trim()).filter(Boolean).join(' > ') || undefined,
    };
  };

  // 页面级粘贴识别：粘贴结构化缺陷文本时自动拦截回填，普通粘贴不受影响。
  useEffect(() => {
    if (pasteModalOpen || aiParseOpen) return;
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text || !looksLikeStructuredDefect(text)) return;
      event.preventDefault();
      tryFillPasted(text);
    };
    document.addEventListener('paste', onPaste, true);
    return () => document.removeEventListener('paste', onPaste, true);
  }, [pasteModalOpen, aiParseOpen]);

  const submit = async (values: DefectFormValues) => {
    if (!project) return;
    if (attachments.some((item) => item.status === 'uploading')) { message.warning('仍有附件在上传中，请等待完成或先取消'); return; }
    const names = moduleNames.map((name) => name.trim()).filter(Boolean);
    if (names.length > 1 && !names[0]) { message.warning('请先填写一级模块'); return; }
    // 软提醒：一级模块建议为项目已有的一级模块（端名/公共能力），非标准值需二次确认（防止模块树被自由输入写乱）
    if (names.length && !level1ConfirmedRef.current && !moduleTree.some((item) => !item.parent_id && item.name.toLowerCase() === names[0].toLowerCase())) {
      setSaving(false);
      Modal.confirm({
        title: `「${names[0]}」不是已有的一级模块`,
        content: '一级模块建议使用端名（门店 Web 端 / 用户端 / 员工端 / 运营管理端）或「公共能力」。确认要创建该模块吗？',
        okText: '确认创建',
        cancelText: '返回修改',
        onOk: () => { level1ConfirmedRef.current = true; void submit(values); },
      });
      return;
    }
    level1ConfirmedRef.current = false;
    setSaving(true);
    try {
      let moduleId: number | null = null;
      if (names.length) {
        const data = await ensureModulePath(project.id, names);
        moduleId = data.module_id || null;
      }
      const context = executionContext ? {
        source: 'execution', case_ids: executionContext.case_ids, exec_record_ids: executionContext.exec_record_ids,
        version_ids: executionContext.version_ids, requirement_point_id: executionContext.requirement_point_id,
      } : {};
      const customFields = Object.fromEntries(Object.entries((values as any).custom_fields || {}).filter(([, value]) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length)));
      const data = await submitDefect({ ...createDefectPayload(project.id, { ...values, module_id: moduleId ?? undefined }, attachments.filter((item) => item.stored_name), context), custom_fields: customFields });
      localStorage.removeItem(draftKey(project.id));
      message.success('缺陷已创建');
      navigate(`/defects/${data.id}`);
    } catch { message.error('创建失败，请检查必填项和负责人'); }
    finally { setSaving(false); }
  };

  const clearDraft = () => {
    if (!project) return;
    // 一键清空表单+草稿+附件属不可逆操作，必须确认（清空点击即丢当前输入）
    modal.confirm({
      title: '清空全部填写内容？',
      content: '表单、草稿与待上传附件将一并清除，不可恢复。',
      okText: '清空',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => {
        localStorage.removeItem(draftKey(project.id));
        form.resetFields(); form.setFieldsValue(DEFAULT_VALUES); setModuleNames(['', '', '']); clearAttachments(); setDuplicates([]); setDraftState('saved');
      },
    });
  };

  return <PageFrame title="新建缺陷" subtitle={executionContext ? `来自执行记录：${executionContext.snapshot?.case_title || '当前用例'}` : undefined} actions={<Space><span className="muted">{draftState === 'saving' ? '保存草稿中' : draftState === 'failed' ? '草稿保存失败' : '草稿已保存'}</span><Button icon={<SnippetsOutlined />} onClick={() => void openPasteModal()}>粘贴识别</Button><Button icon={<DeleteOutlined />} onClick={clearDraft}>清空</Button><Tooltip title="返回队列"><Button type="text" icon={<RollbackOutlined />} aria-label="返回队列" onClick={() => navigate('/defects')} /></Tooltip><Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => form.submit()}>提交缺陷</Button></Space>}>
    <Breadcrumb items={[{ title: '缺陷管理', href: '/defects' }, { title: '新建缺陷' }]} />
    <Form form={form} layout="vertical" initialValues={DEFAULT_VALUES} onFinish={submit} className="defect-create-form-page">
      <div className="defect-create-layout">
        <main>
          <Card title="基本信息">
            <Form.Item label="模板"><div style={{ display: 'flex', gap: 8 }}><Select allowClear style={{ flex: 1 }} placeholder="选择模板自动填充" notFoundContent="暂无模板：填写表单后点「存为模板」" options={meta.templates.map((item) => ({ value: item.id, label: item.name }))} onChange={applyTemplate} />{isSystemAdmin(user) && <Button icon={<SaveOutlined />} onClick={() => setTemplateModal({ open: true, name: '' })}>存为模板</Button>}{isSystemAdmin(user) && selectedTemplateId != null && <Popconfirm title="删除该模板？" description="删除后不可恢复，已有缺陷不受影响" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void deleteTemplate(selectedTemplateId)}><Button danger icon={<DeleteOutlined />} aria-label="删除模板" /></Popconfirm>}</div></Form.Item>
            <Form.Item name="title" label="缺陷标题" rules={[{ required: true, message: '请输入缺陷标题' }]}><Input size="large" placeholder="一句话描述可观察到的问题" onChange={(event) => void checkDuplicates(event.target.value)} /></Form.Item>
            {duplicates.length > 0 && <Alert type="warning" showIcon message="可能重复" description={duplicates.map((item) => <div key={item.id}><a onClick={() => navigate(`/defects/${item.id}`)}>{item.defect_no} · {item.title}</a></div>)} />}
            <Form.Item name="description" label="问题描述" rules={[{ required: true, message: '请输入问题描述' }]}><Input.TextArea rows={5} placeholder="影响范围、触发条件和实际表现" /></Form.Item>
            <div className="defect-form-grid defect-form-grid-3"><Form.Item name="severity" label="严重程度" rules={[{ required: true }]}><Select options={Object.entries(SEVERITY_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item><Form.Item name="priority" label="优先级"><Select options={['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }))} /></Form.Item><Form.Item name="defect_type" label="类型"><Select options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item></div>
          </Card>
          <Card title="分类与流转信息" className="defect-create-section"><div className="defect-form-grid defect-form-grid-2"><Form.Item label="所属项目"><Input value={project?.name || '当前项目'} disabled /></Form.Item><Form.Item label="所属模块"><div className="new-case-module-grid case-editor-module-grid">{[0, 1, 2].map((level) => <AutoComplete key={level} value={moduleNames[level]} options={moduleOptions[level]} disabled={level > 0 && !moduleNames[level - 1].trim()} onChange={(value) => setModuleName(level, value)} onSelect={(value) => setModuleName(level, value)} filterOption={(input, option) => String(option?.label || '').toLowerCase().includes(input.toLowerCase())} placeholder={['一级模块', '二级模块', '三级模块'][level]} />)}</div></Form.Item><Form.Item label="当前状态"><Input value="新建" disabled /></Form.Item><Form.Item label="报告人"><Input value={user?.display_name || user?.username || '当前用户'} disabled /></Form.Item></div></Card>
          <Card title="复现与证据" className="defect-create-section"><Form.Item name="steps" label="复现步骤" rules={[{ required: true, message: '请填写可执行的复现步骤' }]}><Input.TextArea rows={6} placeholder="每行一个操作步骤" /></Form.Item><div className="defect-form-grid defect-form-grid-2"><Form.Item name="expected" label="预期结果"><Input.TextArea rows={4} /></Form.Item><Form.Item name="actual" label="实际结果"><Input.TextArea rows={4} /></Form.Item></div><Divider /><div className="defect-form-grid defect-form-grid-2"><Form.Item name="precondition" label="前置条件"><Input.TextArea rows={3} /></Form.Item><Form.Item name="test_data" label="测试数据"><Input.TextArea rows={3} /></Form.Item><Form.Item name="os" label="操作系统"><Select allowClear options={withLegacyOption(OS_OPTIONS, selectedOs)} placeholder="选择操作系统" /></Form.Item><Form.Item name="browser" label="浏览器 / 客户端"><Select allowClear options={withLegacyOption(BROWSER_OPTIONS, selectedBrowser)} placeholder="选择浏览器或客户端" /></Form.Item><Form.Item name="device" label="设备"><Select allowClear options={withLegacyOption(DEVICE_OPTIONS, selectedDevice)} placeholder="选择设备" /></Form.Item><Form.Item name="build_version" label="构建版本"><Input /></Form.Item></div><Form.Item name="environment" label="环境地址或集群"><Input /></Form.Item><Form.Item name="remark" label="备注"><Input.TextArea rows={3} /></Form.Item><Form.Item label="附件"><Upload customRequest={({ file }) => void uploadAttachmentFile(file as File)} fileList={attachments} itemRender={(origin, item) => {
            const entry = attachments.find((a) => a.uid === item.uid);
            if (entry?.status !== 'error') return origin;
            return <div className="defect-attach-error-row">{origin}<Button size="small" type="link" onClick={() => retryAttachment(item.uid)}>重试</Button></div>;
          }} onRemove={(file) => removeAttachment(file.uid)} multiple><Button icon={<UploadOutlined />}>上传图片、日志或视频</Button></Upload></Form.Item></Card>
          {activeCustomFields.length > 0 && (
            <Card title="扩展字段" className="defect-create-section">
              <div className="defect-form-grid defect-form-grid-2">
                {activeCustomFields.map((field) => (
                  <Form.Item
                    key={field.key}
                    name={['custom_fields', field.key]}
                    label={field.label}
                    rules={field.required ? [{ required: true, message: `请填写${field.label}` }] : undefined}
                  >
                    {field.type === 'select' ? <Select allowClear options={field.options?.map((option) => ({ value: option, label: option }))} placeholder="请选择" />
                      : field.type === 'multiselect' ? <Select mode="multiple" allowClear options={field.options?.map((option) => ({ value: option, label: option }))} placeholder="可多选" />
                        : field.type === 'number' ? <InputNumber style={{ width: '100%' }} placeholder="请输入数字" />
                          : field.type === 'date' ? <Input type="date" />
                            : <Input placeholder="请输入" />}
                  </Form.Item>
                ))}
              </div>
            </Card>
          )}
        </main>
        <aside><Card title="责任与计划"><Form.Item name="assignee_user_id" label="下一节点负责人" rules={[{ required: true, message: '请选择下一节点负责人' }]}><Select showSearch optionFilterProp="label" options={users} /></Form.Item><Form.Item name="verifier_user_id" label="验证人"><Select allowClear showSearch optionFilterProp="label" options={users} /></Form.Item><Form.Item name="found_in_version_id" label="发现版本"><Select allowClear options={versions} /></Form.Item><Form.Item name="target_fix_date" label="计划修复日期"><DatePicker style={{ width: '100%' }} /></Form.Item><Form.Item name="labels" label="标签"><Input placeholder="登录, 回归" /></Form.Item></Card></aside>
      </div>
    </Form>
    {project && (
      <DefectCreateModals
        projectId={project.id}
        pasteModalOpen={pasteModalOpen}
        pasteDraft={pasteDraft}
        templateModal={templateModal}
        savingTemplate={savingTemplate}
        aiParseOpen={aiParseOpen}
        aiInitialText={aiInitialText}
        onPasteDraftChange={setPasteDraft}
        onPasteClose={() => setPasteModalOpen(false)}
        onLocalFill={localFillFromModal}
        onAiFill={aiFillFromModal}
        onAiClose={() => setAiParseOpen(false)}
        onAiApply={(fields) => fillFromParsed(fields)}
        getPageContext={getAiPageContext}
        onTemplateNameChange={(name) => setTemplateModal((current) => ({ ...current, name }))}
        onTemplateClose={() => setTemplateModal({ open: false, name: '' })}
        onTemplateSave={() => void saveAsTemplate()}
      />
    )}
  </PageFrame>;
}
