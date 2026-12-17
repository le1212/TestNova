/**
 * 定时任务抽屉（对标 MeterSphere 测试计划定时任务）：
 * - 管理列表：名称 / 场景 / 节奏 / 环境 / 启停 Switch / 下次执行 / 上次结果（深链运行中心）。
 * - 新建/编辑表单：场景多选、环境、失败继续、节奏 Segmented（每天/每周/每月/高级 cron）
 *   + preview 接口显示未来 3 次执行时间（保存前即可发现节奏配错）。
 * 服务端契约见 server/src/routes/automation.ts schedules 区块。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, Checkbox, Drawer, Empty, Form, Input, Modal, Segmented, Select, Space, Switch, Table, Tag, TimePicker, Tooltip } from 'antd';
import { ClockCircleOutlined, EditOutlined, PlayCircleOutlined, PlusOutlined, RedoOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { createAutomationSchedule, deleteAutomationSchedule, listAutomationSchedules, previewAutomationSchedule, runAutomationScheduleNow, toggleAutomationSchedule, updateAutomationSchedule } from '../../../entities/automation';
import { formatDate } from '../../../shared/lib/date';
import { errorText } from '../../../shared/lib/errorText';
type ScheduleKind = 'daily' | 'weekly' | 'monthly' | 'cron';
type ScenarioLike = { id: number; name: string; format: string; status: string };
type EnvironmentLike = { name: string; base_url: string };

type ScheduleRow = {
  id: number;
  name: string;
  scenario_ids: number[];
  scenario_count: number;
  scenario_names: string[];
  environment_name: string;
  continue_on_failure: number;
  enabled: number;
  schedule_kind: ScheduleKind;
  schedule_config: string;
  schedule_describe: string;
  next_run_at: number | null;
  last_run_at: string | null;
  last_run_id: number | null;
  run_status: { status: string; passed_count: number; failed_count: number; error_count: number } | null;
  creator_name: string | null;
};

const KIND_LABEL: Record<ScheduleKind, string> = { daily: '每天', weekly: '每周', monthly: '每月', cron: '高级 cron' };
const DAY_OPTIONS = [
  { value: 1, label: '周一' }, { value: 2, label: '周二' }, { value: 3, label: '周三' },
  { value: 4, label: '周四' }, { value: 5, label: '周五' }, { value: 6, label: '周六' }, { value: 0, label: '周日' },
];
const RUN_STATUS_TAG: Record<string, { text: string; color: string }> = {
  queued: { text: '排队中', color: 'default' },
  running: { text: '运行中', color: 'processing' },
  completed: { text: '已完成', color: 'success' },
  failed: { text: '未全部通过', color: 'error' },
  cancelled: { text: '已取消', color: 'default' },
};

interface ScheduleFormValues {
  name: string;
  scenarioIds: number[];
  environment?: string;
  continueOnFailure: boolean;
  kind: ScheduleKind;
  time?: Dayjs | null;
  weekdays?: number[];
  days?: number[];
  expression?: string;
}

/** 表单值 → 服务端 schedule_config（按 kind 只携带自己的字段）。 */
function buildConfig(values: ScheduleFormValues): Record<string, unknown> {
  if (values.kind === 'cron') return { expression: (values.expression || '').trim() };
  const config: Record<string, unknown> = { time: values.time ? values.time.format('HH:mm') : '' };
  if (values.kind === 'weekly') config.weekdays = values.weekdays || [];
  if (values.kind === 'monthly') config.days = values.days || [];
  return config;
}

export default function ScheduleDrawer(props: {
  open: boolean;
  onClose: () => void;
  projectId: number;
  scenarios: ScenarioLike[];
  environments: EnvironmentLike[];
  canWrite: boolean;
  onOpenRun: (runId: number) => void;
}) {
  const { open, onClose, projectId, scenarios, environments, canWrite, onOpenRun } = props;
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<ScheduleFormValues>();
  const [schedules, setSchedules] = useState<ScheduleRow[] | null>(null);
  const [editing, setEditing] = useState<ScheduleRow | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [togglingId, setTogglingId] = useState<number | null>(null);

  const kind = Form.useWatch('kind', form);
  const time = Form.useWatch('time', form);
  const weekdays = Form.useWatch('weekdays', form);
  const days = Form.useWatch('days', form);
  const expression = Form.useWatch('expression', form);

  const load = useCallback(async () => {
    if (!projectId) return;
    try {
      const { data } = await listAutomationSchedules(projectId);
      setSchedules(data || []);
    } catch {
      message.error('定时任务列表加载失败');
    }
  }, [projectId, message]);

  useEffect(() => {
    if (open) void load();
    else {
      setSchedules(null);
      setEditing(null);
      setFormOpen(false);
    }
  }, [open, load]);

  // 节奏变化即时预览未来 3 次执行时间；输入不完整时不发请求
  const configReady = useMemo(() => {
    if (kind === 'cron') return Boolean((expression || '').trim());
    if (!time) return false;
    if (kind === 'weekly') return Boolean(weekdays?.length);
    if (kind === 'monthly') return Boolean(days?.length);
    return kind === 'daily';
  }, [kind, time, weekdays, days, expression]);
  const [previewTimes, setPreviewTimes] = useState<number[]>([]);
  useEffect(() => {
    if (!formOpen || !kind || !configReady) { setPreviewTimes([]); return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { data } = await previewAutomationSchedule({
          project_id: projectId,
          schedule_kind: kind,
          schedule_config: buildConfig(form.getFieldsValue() as ScheduleFormValues),
        });
        if (!cancelled) setPreviewTimes(data.next_runs || []);
      } catch {
        if (!cancelled) setPreviewTimes([]);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [formOpen, kind, configReady, time, weekdays, days, expression, projectId, form]);

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({ name: '', scenarioIds: [], environment: undefined, continueOnFailure: true, kind: 'daily', time: dayjs('09:00', 'HH:mm'), weekdays: [1], days: [1], expression: '' });
    setFormOpen(true);
  };

  const openEdit = (row: ScheduleRow) => {
    setEditing(row);
    // 服务端配置按 kind 白名单存储，回填只需读对应字段；缺失字段给默认值避免受控告警
    const config = JSON.parse(row.schedule_config || '{}') as { time?: string; weekdays?: number[]; days?: number[]; expression?: string };
    form.setFieldsValue({
      name: row.name,
      scenarioIds: row.scenario_ids,
      environment: row.environment_name || undefined,
      continueOnFailure: row.continue_on_failure !== 0,
      kind: row.schedule_kind,
      time: config.time ? dayjs(config.time, 'HH:mm') : dayjs('09:00', 'HH:mm'),
      weekdays: config.weekdays?.length ? config.weekdays : [1],
      days: config.days?.length ? config.days : [1],
      expression: config.expression || '',
    });
    setFormOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const payload = {
        project_id: projectId,
        name: values.name.trim(),
        scenario_ids: values.scenarioIds,
        environment: values.environment || '',
        continue_on_failure: values.continueOnFailure,
        schedule_kind: values.kind,
        schedule_config: buildConfig(values),
      };
      if (editing) await updateAutomationSchedule(editing.id, payload);
      else await createAutomationSchedule(payload);
      message.success(editing ? '定时任务已更新' : '定时任务已创建');
      setFormOpen(false);
      void load();
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const toggle = async (row: ScheduleRow) => {
    setTogglingId(row.id);
    try {
      const { data } = await toggleAutomationSchedule(row.id);
      message.success(data.enabled ? `「${row.name}」已启用` : `「${row.name}」已停用`);
      await load();
    } catch (error: any) {
      message.error(errorText(error, '操作失败'));
    } finally {
      setTogglingId(null);
    }
  };

  const runNow = async (row: ScheduleRow) => {
    try {
      const { data } = await runAutomationScheduleNow(row.id);
      message.success(`已提交运行 #${data.id}（${data.total_count} 个场景）`);
      onOpenRun(data.id);
    } catch (error: any) {
      message.error(errorText(error, '执行失败'));
    }
  };

  const remove = (row: ScheduleRow) => {
    Modal.confirm({
      title: `删除定时任务「${row.name}」？`,
      content: '删除后不再自动执行，历史运行记录保留在运行中心。',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await deleteAutomationSchedule(row.id);
          message.success('已删除');
          await load();
        } catch (error: any) {
          message.error(errorText(error, '删除失败'));
        }
      },
    });
  };

  const renderForm = () => (
    <Form form={form} layout="vertical" requiredMark={false}>
      <Form.Item name="name" label="任务名称" rules={[{ required: true, whitespace: true, message: '请输入任务名称' }, { max: 100, message: '不超过 100 字' }]}>
        <Input placeholder="如：接口流程每日回归" />
      </Form.Item>
      <Form.Item name="scenarioIds" label="执行场景" rules={[{ required: true, message: '请至少选择一个场景' }]}>
        <Select
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          maxTagCount="responsive"
          placeholder={scenarios.length ? '选择要定时执行的场景' : '项目暂无自动化场景'}
          options={scenarios.filter((scenario) => scenario.status === 'active').map((scenario) => ({ value: scenario.id, label: `${scenario.name}（${scenario.format === 'api' ? '接口流程' : scenario.format === 'script' ? '脚本' : '步骤'}）` }))}
        />
      </Form.Item>
      <Form.Item name="environment" label="执行环境">
        <Select
          allowClear
          placeholder={environments.length ? '留空使用项目第一个已配置地址的环境' : '项目暂无环境'}
          options={environments.map((env) => ({ value: env.name, label: `${env.name}（${env.base_url || '未设 BASE_URL'}）` }))}
        />
      </Form.Item>
      <Form.Item name="kind" label="执行节奏">
        <Segmented block options={Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))} />
      </Form.Item>
      {(kind === 'daily' || kind === 'weekly' || kind === 'monthly') && (
        <Form.Item name="time" label="执行时间" rules={[{ required: true, message: '请选择执行时间' }]}>
          <TimePicker format="HH:mm" style={{ width: 160 }} minuteStep={5} />
        </Form.Item>
      )}
      {kind === 'weekly' && (
        <Form.Item name="weekdays" label="执行星期" rules={[{ required: true, message: '请选择执行星期' }]}>
          <Checkbox.Group options={DAY_OPTIONS} />
        </Form.Item>
      )}
      {kind === 'monthly' && (
        <Form.Item name="days" label="执行日期" rules={[{ required: true, message: '请选择执行日期' }]} extra="29-31 在小月自动取当月最后一天">
          <Checkbox.Group
            options={Array.from({ length: 31 }, (_, index) => ({ value: index + 1, label: String(index + 1) }))}
            className="automation-schedule-days"
          />
        </Form.Item>
      )}
      {kind === 'cron' && (
        <Form.Item
          name="expression"
          label="cron 表达式"
          rules={[
            { required: true, whitespace: true, message: '请输入 cron 表达式' },
            { pattern: /^[0-9*,\-/ ]+$/, message: '仅支持数字与 * , - / 及空格（5 段：分 时 日 月 周）' },
          ]}
          extra="5 段标准格式：分 时 日 月 周，如 0 9 * * 1-5 表示工作日每天 09:00"
        >
          <Input placeholder="0 9 * * 1-5" allowClear />
        </Form.Item>
      )}
      {formOpen && configReady && (
        <div className="automation-schedule-preview">
          {previewTimes.length ? (
            <>
              <span className="muted">即将执行：</span>
              {previewTimes.map((ms) => <Tag key={ms} style={{ marginInlineEnd: 4 }}>{formatDate(ms, 'MM-DD HH:mm')}</Tag>)}
            </>
          ) : (
            <span className="muted">即将执行：计算中…</span>
          )}
        </div>
      )}
      <Form.Item name="continueOnFailure" valuePropName="checked" style={{ marginBottom: 0 }}>
        <Checkbox>某个场景失败后继续执行其余场景</Checkbox>
      </Form.Item>
    </Form>
  );

  return (
    <Drawer
      title={(
        <Space size={8}>
          <ClockCircleOutlined />
          <span>定时任务</span>
          {schedules && <span className="muted" style={{ fontSize: 12 }}>{schedules.length} 个</span>}
        </Space>
      )}
      placement="right"
      width={860}
      open={open}
      onClose={onClose}
      className="automation-run-center"
      destroyOnClose
      extra={canWrite && <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openCreate}>新建任务</Button>}
    >
      <Table
        size="small"
        rowKey="id"
        dataSource={schedules || []}
        loading={schedules === null}
        pagination={false}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={canWrite ? '还没有定时任务；新建后按节奏自动执行场景' : '还没有定时任务'} /> }}
        columns={[
          { title: '任务', dataIndex: 'name', ellipsis: true, render: (v: string, row: ScheduleRow) => (
            <Space size={6}>
              <strong>{v}</strong>
              {!row.enabled && <Tag style={{ marginRight: 0 }}>已停用</Tag>}
            </Space>
          ) },
          { title: '场景', dataIndex: 'scenario_count', width: 150, ellipsis: true, render: (v: number, row: ScheduleRow) => (
            <Tooltip title={row.scenario_names.join('、') || '场景可能已删除'}>
              <span>{v} 个{row.scenario_names.length ? ` · ${row.scenario_names[0]}${row.scenario_names.length > 1 ? ` 等` : ''}` : ''}</span>
            </Tooltip>
          ) },
          { title: '节奏', dataIndex: 'schedule_describe', width: 170, ellipsis: true },
          { title: '环境', dataIndex: 'environment_name', width: 100, ellipsis: true, render: (v: string) => v || '—' },
          { title: '启停', dataIndex: 'enabled', width: 70, render: (v: number, row: ScheduleRow) => (
            <Switch size="small" checked={v === 1} disabled={!canWrite} loading={togglingId === row.id} onChange={() => void toggle(row)} aria-label={`启停 ${row.name}`} />
          ) },
          { title: '下次执行', dataIndex: 'next_run_at', width: 130, render: (v: number | null, row: ScheduleRow) => (
                      <span className="mono muted">{row.enabled && v ? formatDate(v, 'MM-DD HH:mm') : '—'}</span>
          ) },
          { title: '上次结果', key: 'last_result', width: 130, render: (_: unknown, row: ScheduleRow) => {
            if (!row.run_status) return <span className="muted">—</span>;
            const meta = RUN_STATUS_TAG[row.run_status.status] || RUN_STATUS_TAG.queued;
            const content = row.run_status.status === 'completed' || row.run_status.status === 'failed'
              ? `${row.run_status.passed_count}/${row.run_status.passed_count + row.run_status.failed_count + row.run_status.error_count} 通过`
              : meta.text;
            return (
              <Space size={4}>
                <Tag color={meta.color} style={{ marginRight: 0 }}>{meta.text}</Tag>
                {row.last_run_id && <a onClick={() => onOpenRun(row.last_run_id!)}>#{row.last_run_id}</a>}
                <span className="mono muted" style={{ fontSize: 12 }}>{content}</span>
              </Space>
            );
          } },
          canWrite ? {
            title: '操作', width: 150,
            render: (_: unknown, row: ScheduleRow) => (
              <Space size={0}>
                <Tooltip title="立即执行一次（不改变定时节拍）">
                  <Button type="text" size="small" icon={<PlayCircleOutlined />} aria-label={`立即执行 ${row.name}`} onClick={() => void runNow(row)} />
                </Tooltip>
                <Tooltip title="编辑">
                  <Button type="text" size="small" icon={<EditOutlined />} aria-label={`编辑 ${row.name}`} onClick={() => openEdit(row)} />
                </Tooltip>
                <Tooltip title="删除">
                  <Button type="text" size="small" danger icon={<RedoOutlined rotate={45} />} aria-label={`删除 ${row.name}`} onClick={() => remove(row)} />
                </Tooltip>
              </Space>
            ),
          } : { title: '创建人', dataIndex: 'creator_name', width: 90, ellipsis: true, render: (v: string | null) => v || '—' },
        ]}
      />
      <Modal
        title={editing ? `编辑定时任务：${editing.name}` : '新建定时任务'}
        open={formOpen}
        onCancel={() => setFormOpen(false)}
        onOk={() => void submit()}
        okText={editing ? '保存' : '创建'}
        cancelText="取消"
        okButtonProps={{ loading: submitting }}
        width={560}
        destroyOnClose
      >
        {renderForm()}
      </Modal>
    </Drawer>
  );
}
