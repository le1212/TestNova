/**
 * Mock 规则编辑抽屉（对标 MeterSphere Mock 规则配置）。
 * 交互：选择/新建场景 → 规则列表（优先级排序）→ 规则编辑（匹配条件行 + 响应模板）。
 * 调用 URL 展示在场景卡头部（token 即凭据，复制给外部系统）。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button, Drawer, Empty, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Tooltip, message,
} from 'antd';
import {
  CopyOutlined, DeleteOutlined, EditOutlined, LinkOutlined, PlusOutlined, ReloadOutlined,
} from '@ant-design/icons';
import { createMockRule, createMockScenario, deleteMockRule, deleteMockScenario, listDefinitions, listMockScenarioRules, listMockScenarios, resetMockScenarioToken, setMockRuleEnabled, setMockScenarioEnabled, updateMockRule, updateMockScenario } from '../../../entities/api-test';
import { copyText } from '../../../shared/lib/clipboard';
import { MockRuleEditor, MockScenarioModal } from './MockRuleEditors';
import { errorText } from '../../../shared/lib/errorText';

interface MockScenario {
  id: number;
  project_id: number;
  name: string;
  token: string;
  description: string;
  enabled: number;
  rule_count: number;
  created_at: string;
  updated_at: string;
}

interface MockRule {
  id: number;
  scenario_id: number;
  /** 挂接的接口定义（契约层归属）；NULL = 未挂接 */
  definition_id?: number | null;
  priority: number;
  name: string;
  conditions: MockConditionRow[];
  response_status: number;
  response_headers: string;
  response_body: string;
  response_body_type: string;
  delay_ms: number;
  delay_mode?: string;
  delay_min_ms?: number;
  delay_max_ms?: number;
  enabled: number;
  hit_count: number;
}

interface MockConditionRow {
  source: 'body' | 'query' | 'header';
  path?: string;
  operator: string;
  value?: string;
}

/** 挂接接口定义（规则归属契约层）：下拉选项的最小投影。 */
interface DefinitionOption {
  id: number;
  name: string;
  method: string;
  path: string;
}

interface Props {
  open: boolean;
  projectId?: number;
  /** 新建规则时预填的挂接定义（定义详情 Mock 页「新建规则」入口使用）；选中后可在表单内修改。 */
  definitionId?: number;
  onClose: () => void;
}

function parseConditions(raw: unknown): MockConditionRow[] {
  if (Array.isArray(raw) && raw.length) return raw as MockConditionRow[];
  return [{ source: 'query', path: '', operator: 'equals', value: '' }];
}

export default function MockRuleDrawer({ open, projectId, definitionId, onClose }: Props) {
  const [scenarios, setScenarios] = useState<MockScenario[]>([]);
  const [activeScenario, setActiveScenario] = useState<MockScenario | null>(null);
  const [rules, setRules] = useState<MockRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [definitionOptions, setDefinitionOptions] = useState<DefinitionOption[]>([]);
  const [scenarioModalOpen, setScenarioModalOpen] = useState(false);
  const [editingScenario, setEditingScenario] = useState<MockScenario | null>(null);
  const [scenarioForm] = Form.useForm();
  const [ruleEditorOpen, setRuleEditorOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<MockRule | null>(null);
  const [ruleForm] = Form.useForm();
  const [saving, setSaving] = useState(false);

  const loadScenarios = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const { data } = await listMockScenarios(projectId);
      setScenarios(data.scenarios || []);
      setActiveScenario((current) => {
        if (current) {
          const fresh = (data.scenarios as MockScenario[]).find((s) => s.id === current.id);
          return fresh ?? null;
        }
        return null;
      });
    } catch (error: any) {
      message.error(errorText(error, 'Mock 场景加载失败'));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  const loadRules = useCallback(async (scenarioId: number) => {
    try {
      const { data } = await listMockScenarioRules(scenarioId);
      setRules(data.rules || []);
    } catch (error: any) {
      message.error(errorText(error, '规则加载失败'));
    }
  }, []);

  /** 挂接定义下拉的数据源：抽屉打开时拉一次项目定义列表。 */
  const loadDefinitionOptions = useCallback(async () => {
    if (!projectId) return;
    try {
      const { data } = await listDefinitions(projectId);
      setDefinitionOptions(data.definitions || []);
    } catch {
      // 下拉数据源失败不阻塞抽屉：仅置空，规则仍可保存为未挂接
      setDefinitionOptions([]);
    }
  }, [projectId]);

  useEffect(() => {
    if (open) {
      void loadScenarios();
      void loadDefinitionOptions();
    }
  }, [open, loadScenarios, loadDefinitionOptions]);

  const selectScenario = async (scenario: MockScenario) => {
    setActiveScenario(scenario);
    await loadRules(scenario.id);
  };

  const saveScenario = async () => {
    const values = await scenarioForm.validateFields();
    setSaving(true);
    try {
      if (editingScenario) {
        await updateMockScenario(editingScenario.id, values);
        message.success('场景已更新');
      } else {
        await createMockScenario({ ...values, project_id: projectId });
        message.success('场景已创建');
      }
      setScenarioModalOpen(false);
      await loadScenarios();
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const toggleScenario = async (scenario: MockScenario) => {
    await setMockScenarioEnabled(scenario.id, !scenario.enabled);
    message.success(scenario.enabled ? '场景已停用' : '场景已启用');
    await loadScenarios();
  };

  const resetToken = async (scenario: MockScenario) => {
    await resetMockScenarioToken(scenario.id);
    message.success('调用凭据已重置，旧 URL 立即失效');
    await loadScenarios();
  };

  const removeScenario = async (scenario: MockScenario) => {
    await deleteMockScenario(scenario.id);
    message.success('场景已删除');
    if (activeScenario?.id === scenario.id) {
      setActiveScenario(null);
      setRules([]);
    }
    await loadScenarios();
  };

  const openRuleEditor = (rule: MockRule | null) => {
    setEditingRule(rule);
    ruleForm.setFieldsValue(rule ? {
      name: rule.name,
      priority: rule.priority,
      conditions: parseConditions(rule.conditions),
      response_status: rule.response_status,
      response_body_type: rule.response_body_type,
      response_body: rule.response_body,
      response_headers: rule.response_headers && rule.response_headers !== '{}' ? rule.response_headers : '',
      delay_ms: rule.delay_ms,
      delay_mode: rule.delay_mode ?? 'fixed',
      delay_min_ms: rule.delay_min_ms ?? 0,
      delay_max_ms: rule.delay_max_ms ?? 0,
      definition_id: rule.definition_id ?? undefined,
    } : {
      name: '', priority: 100, conditions: [{ source: 'query', path: '', operator: 'equals', value: '' }],
      response_status: 200, response_body_type: 'json', response_body: '', response_headers: '',
      delay_ms: 0, delay_mode: 'fixed', delay_min_ms: 0, delay_max_ms: 0,
      // 新建时预填调用方指定的挂接定义（定义详情入口带入）；常规入口不带则为空
      definition_id: definitionId ?? undefined,
    });
    setRuleEditorOpen(true);
  };

  const saveRule = async () => {
    if (!activeScenario) return;
    const values = await ruleForm.validateFields();
    setSaving(true);
    try {
      // 空条件行（未填路径的默认行）不上送：引擎语义「空 conditions = 无条件命中」，
      // 注入 query.'' equals '' 之类的死条件会让兜底规则永不命中
      values.conditions = (values.conditions || []).filter(
        (row: MockConditionRow) => row.operator === 'exists' || (row.path && String(row.path).trim())
      );
      if (editingRule) {
        await updateMockRule(editingRule.id, values);
        message.success('规则已更新');
      } else {
        await createMockRule(activeScenario.id, values);
        message.success('规则已创建');
      }
      setRuleEditorOpen(false);
      await loadRules(activeScenario.id);
      await loadScenarios();
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const toggleRule = async (rule: MockRule) => {
    await setMockRuleEnabled(rule.id, !rule.enabled);
    message.success(rule.enabled ? '规则已停用' : '规则已启用');
    await loadRules(rule.scenario_id);
    await loadScenarios();
  };

  const removeRule = async (rule: MockRule) => {
    await deleteMockRule(rule.id);
    message.success('规则已删除');
    await loadRules(rule.scenario_id);
    await loadScenarios();
  };

  const copyUrl = (scenario: MockScenario) => {
    const url = `${location.origin}/mock/${scenario.token}/`;
    void copyText(url);
    message.success('调用 URL 已复制');
  };

  const ruleColumns = [
    { title: '优先级', dataIndex: 'priority', width: 72, sorter: (a: MockRule, b: MockRule) => a.priority - b.priority },
    { title: '名称', dataIndex: 'name', ellipsis: true, render: (value: string) => value || '—' },
    {
      title: '条件', key: 'conditions', ellipsis: true,
      render: (_: unknown, record: MockRule) => {
        const rows = parseConditions(record.conditions);
        if (!record.conditions || (record.conditions as unknown[]).length === 0) return <Tag>无条件（兜底）</Tag>;
        return <span className="mock-condition-summary">{rows.map((row) => `${row.source}.${row.path || '*'} ${row.operator}`).join('；')}</span>;
      },
    },
    { title: '响应', dataIndex: 'response_status', width: 72, render: (status: number) => <Tag color={status < 400 ? 'success' : 'error'}>{status}</Tag> },
    { title: '命中', dataIndex: 'hit_count', width: 64, align: 'center' as const },
    { title: '启用', dataIndex: 'enabled', width: 64, render: (enabled: number, record: MockRule) => <Switch size="small" checked={Boolean(enabled)} onChange={() => void toggleRule(record)} /> },
    {
      title: '', key: 'actions', width: 88,
      render: (_: unknown, record: MockRule) => (
        <Space size={4}>
          <Tooltip title="编辑"><Button type="text" size="small" icon={<EditOutlined />} onClick={() => openRuleEditor(record)} /></Tooltip>
          <Popconfirm title="删除该规则？" onConfirm={() => void removeRule(record)}>
            <Tooltip title="删除"><Button type="text" size="small" danger icon={<DeleteOutlined />} /></Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Drawer
      title="Mock 服务"
      width={720}
      open={open}
      onClose={onClose}
      extra={(
        <Button
          type="primary" icon={<PlusOutlined />}
          onClick={() => { setEditingScenario(null); scenarioForm.setFieldsValue({ name: '', description: '' }); setScenarioModalOpen(true); }}
        >
          新建场景
        </Button>
      )}
      destroyOnClose
    >
      <div className="mock-scenario-list">
        {loading ? (
          <div className="mock-empty-hint">加载中…</div>
        ) : !scenarios.length ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 Mock 场景，点击右上角新建" />
        ) : (
          scenarios.map((scenario) => (
            <div key={scenario.id} className={`mock-scenario-card ${activeScenario?.id === scenario.id ? 'active' : ''}`} onClick={() => void selectScenario(scenario)}>
              <div className="mock-scenario-head">
                <span className="mock-scenario-name">{scenario.name}</span>
                <Space size={4} onClick={(event) => event.stopPropagation()}>
                  <Tag color={scenario.enabled ? 'success' : 'default'}>{scenario.enabled ? '启用' : '停用'}</Tag>
                  <Switch size="small" checked={Boolean(scenario.enabled)} onChange={() => void toggleScenario(scenario)} />
                  <Tooltip title="复制调用 URL"><Button type="text" size="small" icon={<CopyOutlined />} onClick={() => copyUrl(scenario)} /></Tooltip>
                  <Tooltip title="重置凭据（旧 URL 失效）"><Popconfirm title="重置后旧调用 URL 立即失效，确认？" onConfirm={() => void resetToken(scenario)}><Button type="text" size="small" icon={<ReloadOutlined />} /></Popconfirm></Tooltip>
                  <Tooltip title="编辑"><Button type="text" size="small" icon={<EditOutlined />} onClick={() => { setEditingScenario(scenario); scenarioForm.setFieldsValue({ name: scenario.name, description: scenario.description }); setScenarioModalOpen(true); }} /></Tooltip>
                  <Popconfirm title={`删除场景「${scenario.name}」及其全部规则？`} onConfirm={() => void removeScenario(scenario)}>
                    <Tooltip title="删除"><Button type="text" size="small" danger icon={<DeleteOutlined />} /></Tooltip>
                  </Popconfirm>
                </Space>
              </div>
              <div className="mock-scenario-meta">
                <LinkOutlined /> <code className="mock-url">{location.origin}/mock/{scenario.token}/任意路径</code>
                <span className="mock-scenario-count">{scenario.rule_count} 条规则</span>
              </div>
              {scenario.description && <div className="mock-scenario-desc">{scenario.description}</div>}
            </div>
          ))
        )}
      </div>

      {activeScenario && (
        <div className="mock-rules-panel">
          <div className="mock-rules-head">
            <span>响应规则（命中优先级最高且条件全满足的一条）</span>
            <Button size="small" icon={<PlusOutlined />} onClick={() => openRuleEditor(null)}>新增规则</Button>
          </div>
          <Table
            rowKey="id" size="small"
            columns={ruleColumns} dataSource={rules}
            pagination={false}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无规则；新增一条无条件规则可作为兜底响应" /> }}
          />
        </div>
      )}

      <MockScenarioModal
        open={scenarioModalOpen}
        editing={Boolean(editingScenario)}
        form={scenarioForm}
        saving={saving}
        onClose={() => setScenarioModalOpen(false)}
        onSave={() => void saveScenario()}
      />
      <MockRuleEditor
        open={ruleEditorOpen}
        editing={Boolean(editingRule)}
        form={ruleForm}
        saving={saving}
        definitionOptions={definitionOptions}
        onClose={() => setRuleEditorOpen(false)}
        onSave={() => void saveRule()}
      />

    </Drawer>
  );
}
