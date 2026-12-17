/** 字段映射弹层：把来源列映射到目标字段，并提示重复目标。 */
import { Modal, Select, Tag, Tooltip } from 'antd';
import { FIELD_OPTIONS } from '../config/mapping';

interface Props {
  open: boolean;
  fields: string[];
  samples: Record<string, string>;
  mapping: Record<string, string>;
  duplicatedTargets: Map<string, string>;
  onChange: (field: string, value: string) => void;
  onClose: () => void;
}

export default function FieldMappingModal({ open, fields, samples, mapping, duplicatedTargets, onChange, onClose }: Props) {
  return (
    <Modal title="字段映射" open={open} onCancel={onClose} onOk={onClose} width={680} okText="完成">
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
        已按列名自动识别（兼容禅道导出列名），可手工调整；同一目标字段只会取第一列的值，选择「忽略该列」将丢弃对应数据。
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 420, overflow: 'auto', paddingRight: 4 }}>
        {fields.map((field) => (
          <div key={field} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ width: 210, minWidth: 0 }}>
              <div className="mono" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={field}>
                {field}
              </div>
              <div className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={samples[field]}>
                {samples[field] || '（空列）'}
              </div>
            </div>
            <Select
              style={{ flex: 1 }}
              size="small"
              value={mapping[field] ?? '__ignore__'}
              onChange={(value) => onChange(field, value)}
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
  );
}
