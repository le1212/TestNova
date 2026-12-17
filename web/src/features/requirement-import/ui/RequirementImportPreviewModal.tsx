import { Alert, Button, Input, Modal, Select } from 'antd';
import { DeleteOutlined, PlusOutlined, RobotOutlined, UndoOutlined } from '@ant-design/icons';
import { ResizableTable } from '../../../shared/ui';
import type { RequirementImportPreview, RequirementPointInput, RequirementPriority } from '../../../entities/requirement';

type RequirementImportPreviewModalProps = {
  preview: RequirementImportPreview | null;
  name: string;
  saving: boolean;
  /** AI 结构化纠偏进行中 */
  structuring: boolean;
  /** 后台结构化任务运行中（可取消） */
  structureTaskRunning: boolean;
  onAiStructure: () => void;
  onCancelStructure: () => void;
  /** 规则解析结果仍在（可一键恢复），且当前展示的是 AI 结构化结果 */
  canRestoreRule: boolean;
  onRestoreRule: () => void;
  onClose: () => void;
  onConfirm: () => void;
  onNameChange: (value: string) => void;
  onRowChange: (index: number, patch: Partial<RequirementPointInput>) => void;
  onRemovePoint: (index: number) => void;
  onAddPoint: () => void;
};

export default function RequirementImportPreviewModal(props: RequirementImportPreviewModalProps) {
  const {
    preview, name, saving, structuring, structureTaskRunning, onAiStructure, onCancelStructure, canRestoreRule, onRestoreRule,
    onClose, onConfirm, onNameChange, onRowChange, onRemovePoint, onAddPoint,
  } = props;
  /** 原文整理提示：编号式原文被自动补齐章节标题时如实告知 */
  const outlineNotes = preview?.outline_notes?.filter(Boolean) ?? [];

  return (
    <Modal
        title="确认导入需求"
        open={Boolean(preview)}
        onCancel={onClose}
        width={920}
        okText={`确认保存（${preview?.points?.filter((p) => p.title?.trim()).length || 0} 个需求点）`}
        onOk={onConfirm}
        okButtonProps={{ loading: saving }}
        destroyOnHidden
      >
        {preview && (
          <div>
            <Alert
                type={preview.extract_mode === 'structured' ? 'success' : 'info'}
              showIcon
              style={{ marginBottom: 8 }}
              message={
                preview.extract_mode === 'structured'
                  ? `已按文档标题层级识别 ${preview.points.length} 个需求点，请核对后确认保存（四级及以下内容已并入所属功能描述）`
                  : `已解析 ${preview.points.length} 个需求点，请核对调整后保存`
              }
              description={outlineNotes.length > 0 ? outlineNotes.join('；') : undefined}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              {structureTaskRunning ? (
                <>
                  <Button size="small" type="primary" ghost icon={<RobotOutlined />} loading>后台结构化中…</Button>
                  <Button size="small" danger onClick={onCancelStructure}>取消任务</Button>
                </>
              ) : (
                <Button size="small" type="primary" ghost icon={<RobotOutlined />} loading={structuring} onClick={onAiStructure}>
                  AI 结构化纠偏
                </Button>
              )}
              {canRestoreRule && (
                <Button size="small" icon={<UndoOutlined />} onClick={onRestoreRule}>恢复规则解析结果</Button>
              )}
              <span className="muted" style={{ fontSize: 12 }}>
                AI 以文档原文为唯一事实源：合并章节伪需求点、拆分一点多义、补全表格内容；结果只回填本表，确认保存前可撤销。
              </span>
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <span className="muted" style={{ fontSize: 13, lineHeight: '32px' }}>需求名称：</span>
              <Input value={name} onChange={(e) => onNameChange(e.target.value)} style={{ maxWidth: 360 }} />
            </div>
            <ResizableTable
              size="small"
              rowKey={(_, i) => String(i)}
              dataSource={preview.points}
              pagination={{ pageSize: 10, showSizeChanger: false }}
              columns={[
                {
                  title: '需求点标题', dataIndex: 'title', width: 260,
                  render: (v: string, _row: RequirementPointInput, i: number) => (
                    <Input size="small" value={v || ''} onChange={(e) => onRowChange(i, { title: e.target.value })} />
                  ),
                },
                {
                  title: '描述', dataIndex: 'description',
                  render: (v: string, _row: RequirementPointInput, i: number) => (
                    <Input.TextArea
                      size="small"
                      autoSize={{ minRows: 1, maxRows: 4 }}
                      value={v || ''}
                      onChange={(e) => onRowChange(i, { description: e.target.value })}
                    />
                  ),
                },
                {
                  title: '分类', dataIndex: 'category', width: 110,
                  render: (v: string, _row: RequirementPointInput, i: number) => (
                    <Input size="small" value={v || ''} onChange={(e) => onRowChange(i, { category: e.target.value })} />
                  ),
                },
                {
                  title: '优先级', dataIndex: 'priority', width: 90,
                  render: (v: string, _row: RequirementPointInput, i: number) => (
                    <Select
                      size="small"
                      style={{ width: '100%' }}
                      value={(v || 'P2') as RequirementPriority}
                      onChange={(priority: RequirementPriority) => onRowChange(i, { priority })}
                      options={['P0', 'P1', 'P2', 'P3'].map((x) => ({ value: x, label: x }))}
                    />
                  ),
                },
                {
                  title: '', width: 50,
                  render: (_value: unknown, _row: RequirementPointInput, i: number) => (
                    <Button size="small" type="text" danger icon={<DeleteOutlined />}
                      onClick={() => onRemovePoint(i)} />
                  ),
                },
              ]}
            />
            <Button size="small" type="dashed" icon={<PlusOutlined />} style={{ marginTop: 8 }}
              onClick={onAddPoint}>
              手动添加需求点
            </Button>
            {preview.raw_content && (
              <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                文档原文（{preview.raw_content.length} 字符）将随需求一并保存，保存后可点击「查看原文」核对。
              </div>
            )}
          </div>
        )}
      </Modal>
  );
}
