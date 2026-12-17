/** 从接口定义库挑选并插入流程步骤（数据由编辑器持有，弹窗只负责搜索与展示）。 */
import { Empty, Input, Modal } from 'antd';
import { METHOD_COLOR, type ApiDefinitionLite } from '../lib/apiFlowModel';

interface Props {
  open: boolean;
  definitions: ApiDefinitionLite[];
  keyword: string;
  onKeywordChange: (value: string) => void;
  onClose: () => void;
  onInsert: (definition: ApiDefinitionLite) => void;
}

export default function ApiFlowDefinitionModal({
  open,
  definitions,
  keyword,
  onKeywordChange,
  onClose,
  onInsert,
}: Props) {
  const filtered = definitions.filter((definition) => (
    !keyword.trim()
    || definition.name.toLowerCase().includes(keyword.trim().toLowerCase())
    || definition.path.toLowerCase().includes(keyword.trim().toLowerCase())
  ));
  return (
    <Modal
      title="从接口定义库插入步骤"
      open={open}
      onCancel={onClose}
      footer={null}
      width={640}
      destroyOnClose
    >
      <Input.Search
        placeholder="搜索接口名称或路径"
        value={keyword}
        onChange={(event) => onKeywordChange(event.target.value)}
        style={{ marginBottom: 8 }}
        allowClear
      />
      <div className="api-flow-definition-list">
        {!filtered.length ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="接口定义库为空；可在「接口测试」页导入 OpenAPI 或手动新建" />
        ) : filtered.map((definition) => (
          <div key={definition.id} className="api-flow-definition-row" onClick={() => onInsert(definition)}>
            <span className="api-flow-method" style={{ color: METHOD_COLOR[definition.method] }}>{definition.method}</span>
            <span className="api-flow-def-name">{definition.name}</span>
            <span className="api-flow-def-path">{definition.path}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
