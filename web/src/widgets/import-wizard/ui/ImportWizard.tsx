/**
 * 企业级导入向导：上传解析 → 字段映射与校验 → 确认导入。
 *
 * 行数据、字段清洗与校验结果全部来自服务端管线，前端只负责展示、调整映射、补填标题与提交，
 * 保证「预览所见 = 实际写入」。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Input, Modal, Radio, Select, Space, Steps, Switch, Tag, Tooltip, Upload } from 'antd';
import { DownloadOutlined, FileExcelOutlined, InboxOutlined, SettingOutlined, UndoOutlined } from '@ant-design/icons';
import {
  uploadImportFile, validateImportSession, commitImportSession,
  downloadImportReport, undoImportBatch, downloadImportTemplate,
} from '../api/importClient';
import { CASE_STATUS_MAP } from '../../../entities/case';
import { ResizableTable, openDangerConfirm } from '../../../shared/ui';

interface Props {
  projectId: number;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}

interface Issue {
  row: number;
  field?: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

interface ImportRow {
  index: number;
  values: Record<string, any>;
  issues: Issue[];
  action: 'insert' | 'update' | 'skip' | 'invalid';
}

const FIELD_OPTIONS: { value: string; label: string }[] = [
  { value: 'title', label: '标题（必填）' },
  { value: 'external_id', label: '用例编号' },
  { value: 'module', label: '模块（支持 一级/二级/三级）' },
  { value: 'module1', label: '一级模块' },
  { value: 'module2', label: '二级模块' },
  { value: 'module3', label: '三级模块' },
  { value: 'priority', label: '优先级' },
  { value: 'type', label: '类型' },
  { value: 'status', label: '状态（生效/草稿/已评审/停用）' },
  { value: 'tags', label: '标签' },
  { value: 'precondition', label: '前置条件' },
  { value: 'steps', label: '测试步骤' },
  { value: 'expected', label: '预期结果' },
  { value: 'author', label: '负责人' },
  { value: 'endpoints', label: '涉及端（按名称匹配）' },
  { value: 'test_data', label: '测试数据' },
  { value: 'case_level', label: '用例级别' },
  { value: 'scenario', label: '场景' },
  { value: 'design_tech', label: '设计技术' },
  { value: 'smoke_test', label: '冒烟测试' },
  { value: 'test_status', label: '测试状态' },
  { value: 'tester', label: '测试人' },
  { value: 'tested_at', label: '测试时间' },
  { value: 'actual_result', label: '实际结果' },
  { value: 'remark', label: '备注' },
  { value: '__ignore__', label: '忽略该列' },
];

const ACTION_TAG: Record<ImportRow['action'], JSX.Element> = {
  insert: <Tag color="blue">新增</Tag>,
  update: <Tag color="orange">覆盖</Tag>,
  skip: <Tag>跳过</Tag>,
  invalid: <Tag color="red">不导入</Tag>,
};

function shortMessage(message: string): string {
  return message.length > 14 ? `${message.slice(0, 14)}…` : message;
}

export default function ImportWizard({ projectId, open, onClose, onDone }: Props) {
  const { message, modal } = AntApp.useApp();
  const [step, setStep] = useState(0);
  const [session, setSession] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState('add');
  const [patches, setPatches] = useState<Record<number, Record<string, string>>>({});
  const [validation, setValidation] = useState<any>(null);
  const [validating, setValidating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const validateSeq = useRef(0);

  const reset = () => {
    validateSeq.current += 1;
    setStep(0);
    setSession(null);
    setMapping({});
    setPatches({});
    setConflict('add');
    setValidation(null);
    setResult(null);
    setOnlyIssues(false);
    setMapOpen(false);
  };

  const onUpload = async (file: File) => {
    setUploading(true);
    try {
      const data = await uploadImportFile(projectId, file);
      setSession(data);
      setMapping(data.mapping || {});
      setPatches({});
      setConflict('add');
      setValidation(null);
      setOnlyIssues(false);
      setStep(1);
      if (data.errors?.length) message.warning('文件已解析，但存在需要确认的问题，请在预览中查看');
    } catch (error: any) {
      message.error(error?.message || '文件解析失败');
    } finally {
      setUploading(false);
    }
    return false;
  };

  // 映射 / 重复策略 / 行级修正变化后防抖重算；旧请求的结果按序号丢弃，避免慢响应盖掉新结果
  useEffect(() => {
    if (!session || step !== 1) return;
    const seq = ++validateSeq.current;
    const timer = setTimeout(async () => {
      setValidating(true);
      try {
        const data = await validateImportSession(session.session_id, { mapping, conflict, patches });
        if (validateSeq.current === seq) setValidation(data);
      } catch {
        // 全局拦截器已提示错误
      } finally {
        if (validateSeq.current === seq) setValidating(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [session, step, mapping, conflict, patches]);

  const stats = validation?.stats;
  const rows: ImportRow[] = validation?.rows || [];
  const displayRows = useMemo(
    () => (onlyIssues ? rows.filter((row) => row.issues?.length) : rows),
    [rows, onlyIssues]
  );
  const sampleValues = session?.samples || {};

  const titleValue = (row: ImportRow) => patches[row.index]?.title ?? row.values.title ?? '';
  const setTitlePatch = (index: number, value: string) =>
    setPatches((prev) => ({ ...prev, [index]: { ...prev[index], title: value } }));

  const onCommit = async () => {
    if (!session) return;
    setCommitting(true);
    try {
      const data = await commitImportSession(session.session_id, { mapping, conflict, patches });
      setResult(data);
      setStep(2);
      onDone();
    } catch {
      // 全局拦截器已提示错误
    } finally {
      setCommitting(false);
    }
  };

  const onReport = async () => {
    if (!session) return;
    await downloadImportReport(session.session_id, { mapping, conflict, patches }, `${String(session.filename).replace(/.[^.]+$/, '')}-导入问题报告.xlsx`);
  };

  const onUndo = () => {
    openDangerConfirm(modal, {
      title: '撤销本次导入？',
      description: `将删除本次新增的 ${result.inserted} 条用例，并恢复 ${result.updated} 条被覆盖的用例；已有执行记录或缺陷关联的用例会保留（仅解除批次标记）。`,
      okText: '撤销导入',
      onConfirm: async () => {
        const data = await undoImportBatch(result.batch_id);
        message.success(`已撤销：删除 ${data.deleted} 条、恢复 ${data.restored} 条、保留 ${data.retained} 条`);
        onDone();
        reset();
        onClose();
      },
    });
  };

  const onTemplate = async (format: string) => {
    await downloadImportTemplate(format);
  };

  /** 同一目标字段被多列映射时提示，避免「后者覆盖前者」的静默错误 */
  const duplicatedTargets = useMemo(() => {
    const sourcesByTarget = new Map<string, string[]>();
    for (const [source, target] of Object.entries(mapping)) {
      if (!target || target === '__ignore__') continue;
      sourcesByTarget.set(target, [...(sourcesByTarget.get(target) || []), source]);
    }
    const duplicated = new Map<string, string>();
    for (const [target, sources] of sourcesByTarget) {
      if (sources.length < 2) continue;
      const label = (FIELD_OPTIONS.find((option) => option.value === target)?.label || target).split('（')[0];
      for (const source of sources) duplicated.set(source, label);
    }
    return duplicated;
  }, [mapping]);

  const issueTags = (issues: Issue[]) => {
    if (!issues?.length) return <span className="muted">—</span>;
    return (
      <Tooltip title={issues.map((issue) => `${issue.severity === 'error' ? '错误' : '警告'}：${issue.message}`).join('\n')}>
        <span>
          {issues.slice(0, 2).map((issue, index) => (
            <Tag key={index} color={issue.severity === 'error' ? 'red' : 'orange'} style={{ marginRight: 4 }}>
              {shortMessage(issue.message)}
            </Tag>
          ))}
          {issues.length > 2 && <Tag>+{issues.length - 2}</Tag>}
        </span>
      </Tooltip>
    );
  };

  const renderFooter = () => {
    if (step === 1) {
      return [
        <Button key="map" icon={<SettingOutlined />} onClick={() => setMapOpen(true)}>字段映射</Button>,
        <Button key="report" icon={<FileExcelOutlined />} disabled={!validation?.issues?.length} onClick={onReport}>下载问题报告</Button>,
        <Button key="back" onClick={reset}>重新上传</Button>,
        <Button key="ok" type="primary" loading={committing} disabled={validating || !stats?.valid} onClick={onCommit}>
          确认导入（{stats?.valid ?? 0} 条）
        </Button>,
      ];
    }
    if (step === 2) {
      return [
        result?.undo_available ? (
          <Button key="undo" danger icon={<UndoOutlined />} onClick={onUndo}>撤销本次导入</Button>
        ) : null,
        <Button key="done" type="primary" onClick={() => { reset(); onClose(); }}>完成</Button>,
      ];
    }
    return null;
  };

  return (
    <Modal
      title="导入用例"
      open={open}
      onCancel={() => {
        reset();
        onClose();
      }}
      width={980}
      footer={renderFooter()}
      destroyOnHidden
    >
      <Steps
        current={step}
        size="small"
        style={{ marginBottom: 16, maxWidth: 480 }}
        items={[{ title: '选择文件' }, { title: '映射与校验' }, { title: '导入完成' }]}
      />

      {step === 0 && (
        <div>
          <Upload.Dragger accept=".xlsx,.xls,.xlsm,.csv,.yaml,.yml,.json,.xmind" maxCount={1} showUploadList={false} beforeUpload={onUpload} disabled={uploading}>
            <p className="ant-upload-drag-icon"><InboxOutlined /></p>
            <p className="ant-upload-text">{uploading ? '正在解析文件…' : '点击或拖拽文件到此处'}</p>
            <p className="ant-upload-hint">
              支持 xlsx / xls / csv / yaml / json / xmind，单文件不超过 20MB、单次最多 2 万行；多行步骤用换行分隔
            </p>
          </Upload.Dragger>
          <Alert
            type="info"
            showIcon
            style={{ marginTop: 12 }}
            message="Xmind 脑图约定：有子分支的节点视为模块，末级节点为用例标题（模块=层级路径）；P0-P3 写在标题里自动识别"
          />
          <div style={{ marginTop: 12, display: 'flex', gap: 10, alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 13 }}>没有模板？下载：</span>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => onTemplate('xlsx')}>xlsx（含填写说明）</Button>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => onTemplate('yaml')}>yaml</Button>
            <Button size="small" icon={<DownloadOutlined />} onClick={() => onTemplate('csv')}>csv</Button>
          </div>
        </div>
      )}

      {step === 1 && session && (
        <div>
          <Alert
            type={stats?.error ? 'warning' : 'success'}
            showIcon
            style={{ marginBottom: 12 }}
            message={`文件「${session.filename}」共 ${stats?.total ?? 0} 行：可导入 ${stats?.valid ?? 0} 行，错误 ${stats?.error ?? 0} 行，警告 ${stats?.warning ?? 0} 行`}
            description={
              <span className="muted">
                按当前策略预计：新增 {stats?.insert ?? 0} 条、覆盖 {stats?.update ?? 0} 条、跳过 {stats?.skip ?? 0} 条
                {stats?.duplicate_in_file ? `；文件内重复 ${stats.duplicate_in_file} 行` : ''}
                {stats?.duplicate_in_db ? `；库内同名 ${stats.duplicate_in_db} 行` : ''}
                {Number(stats?.similar_in_db || 0) > 0 ? `；内容相似 ${stats.similar_in_db} 行（标题不同但内容高度相似，请确认是否重复）` : ''}
                {conflict === 'add' && Number(stats?.duplicate_in_db || 0) > 0
                  ? '；当前为「全部新增」策略，库内同名行将形成重复用例，建议改选「跳过已有」或「覆盖已有」'
                  : ''}
                {Number(stats?.requirement_matched || 0) + Number(stats?.requirement_unmatched || 0) > 0
                  ? `；需求点归属：命中 ${stats?.requirement_matched ?? 0} 行、未匹配 ${stats?.requirement_unmatched ?? 0} 行（未匹配保留原关联）`
                  : ''}
                {validation?.rows_truncated ? `；仅预览前 ${validation.rows.length} 行（问题清单与报告为全量）` : ''}
              </span>
            }
          />
          {session.errors?.length > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message="文件解析提示"
              description={session.errors.map((error: any) => error.message).join('；')}
            />
          )}
          {session.sheet_info?.length > 0 && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message="工作表识别"
              description={session.sheet_info.join('；')}
            />
          )}
          {validation?.modules_to_create?.length > 0 && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message={`将自动创建 ${validation.modules_to_create.length} 个模块`}
              description={validation.modules_to_create.slice(0, 5).join('、') + (validation.modules_to_create.length > 5 ? ` 等 ${validation.modules_to_create.length} 个` : '')}
            />
          )}
          {validation?.unmatched_endpoints?.length > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message="涉及端未匹配"
              description={`以下名称在项目「涉及端」配置中不存在，导入时会被忽略：${validation.unmatched_endpoints.join('、')}`}
            />
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 12, flexWrap: 'wrap' }}>
            <Space size={12}>
              <span>
                <span className="muted" style={{ marginRight: 8 }}>重复用例：</span>
                <Radio.Group size="small" value={conflict} onChange={(event) => setConflict(event.target.value)}>
                  <Radio value="add">全部新增</Radio>
                  <Radio value="overwrite">覆盖已有</Radio>
                  <Radio value="skip">跳过已有</Radio>
                </Radio.Group>
              </span>
              <span>
                <Switch size="small" checked={onlyIssues} onChange={setOnlyIssues} style={{ marginRight: 4 }} />
                <span className="muted">只看问题行</span>
              </span>
            </Space>
            <span className="muted" style={{ fontSize: 12 }}>标题可在此直接补填，缺失的行不会导入</span>
          </div>

          <ResizableTable
            size="small"
            loading={validating}
            dataSource={displayRows}
            rowKey={(row: ImportRow) => String(row.index)}
            pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (total: number) => `共 ${total} 行` }}
            rowClassName={(row: ImportRow) =>
              row.issues?.some((issue) => issue.severity === 'error') ? 'import-row-error' : row.issues?.length ? 'import-row-warning' : ''
            }
            columns={[
              { title: '行', width: 54, align: 'right', render: (_: any, row: ImportRow) => row.index + 1 },
              {
                title: '标题 *', width: 230,
                render: (_: any, row: ImportRow) => (
                  <Input
                    size="small"
                    value={titleValue(row)}
                    status={titleValue(row) ? undefined : 'error'}
                    placeholder={titleValue(row) ? '' : '必填，请补充'}
                    onChange={(event) => setTitlePatch(row.index, event.target.value)}
                  />
                ),
              },
              { title: '模块', width: 150, ellipsis: true, render: (_: any, row: ImportRow) => row.values.module || <span className="muted">—</span> },
              { title: '优先级', width: 72, render: (_: any, row: ImportRow) => row.values.priority },
              { title: '类型', width: 72, render: (_: any, row: ImportRow) => row.values.type },
              { title: '状态', width: 72, render: (_: any, row: ImportRow) => CASE_STATUS_MAP[row.values.status] || <span className="muted">—</span> },
              {
                title: '标签', width: 120, ellipsis: true,
                render: (_: any, row: ImportRow) => (row.values.tags?.length ? row.values.tags.join('、') : <span className="muted">—</span>),
              },
              { title: '步骤', width: 64, render: (_: any, row: ImportRow) => (row.values.steps?.length ? `${row.values.steps.length} 步` : <span className="muted">—</span>) },
              { title: '预期', width: 56, render: (_: any, row: ImportRow) => (row.values.expected ? '✓' : <span className="muted">—</span>) },
              { title: '处理', width: 72, render: (_: any, row: ImportRow) => ACTION_TAG[row.action] },
              { title: '问题', width: 220, render: (_: any, row: ImportRow) => issueTags(row.issues) },
            ]}
          />
        </div>
      )}

      {step === 2 && result && (
        <div>
          <Alert
            type={result.failed ? 'warning' : 'success'}
            showIcon
            message={`导入完成：新增 ${result.inserted} 条、覆盖 ${result.updated} 条、跳过 ${result.skipped} 条${result.failed ? `、未导入 ${result.failed} 条` : ''}${result.modules_bootstrapped ? `；已按需求分类自动创建 ${result.modules_bootstrapped} 个模块` : ''}${result.modules_backfilled ? `，按需求点回填模块 ${result.modules_backfilled} 条` : ''}`}
            description={
              <span className="muted">
                {result.failed
                  ? '未导入的行存在必填项缺失等问题，可下载问题报告核对后重新导入。'
                  : '导入结果已生效，如需回退可点「撤销本次导入」。'}
              </span>
            }
          />
        </div>
      )}

      <Modal
        title="字段映射"
        open={mapOpen}
        onCancel={() => setMapOpen(false)}
        onOk={() => setMapOpen(false)}
        width={680}
        okText="完成"
      >
        <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
          已按列名自动识别，可手工调整；同一目标字段只会取第一列的值，选择「忽略该列」将丢弃对应数据。
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 420, overflow: 'auto', paddingRight: 4 }}>
          {(session?.fields || []).map((field: string) => (
            <div key={field} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ width: 210, minWidth: 0 }}>
                <div className="mono" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={field}>
                  {field}
                </div>
                <div className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={sampleValues[field]}>
                  {sampleValues[field] || '（空列）'}
                </div>
              </div>
              <Select
                style={{ flex: 1 }}
                size="small"
                value={mapping[field] ?? '__ignore__'}
                onChange={(value) => setMapping((prev) => ({ ...prev, [field]: value }))}
                options={FIELD_OPTIONS}
                showSearch
                optionFilterProp="label"
                status={duplicatedTargets.has(field) ? 'warning' : undefined}
              />
              {duplicatedTargets.has(field) && (
                <Tooltip title={`「${duplicatedTargets.get(field)}」已有其它列映射，本列的值不会被采用`}>
                  <Tag color="orange">重复</Tag>
                </Tooltip>
              )}
            </div>
          ))}
        </div>
      </Modal>
    </Modal>
  );
}
