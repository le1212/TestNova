/**
 * Postman 导入弹窗：选择集合（Collection v2.x）与环境（Environment）导出的 JSON，
 * 服务端识别并入库；集合请求展开为接口用例，环境按名称 upsert 为运行环境。
 */
import { useState } from 'react';
import { App as AntApp, Button, Checkbox, Modal, Tag, Upload } from 'antd';
import { CloudUploadOutlined } from '@ant-design/icons';
import { importPostman } from '../../../entities/api-test';
import { errorText } from '../../../shared/lib/errorText';

export interface PostmanImportSummary {
  environments: number;
  cases: number;
  updated?: number;
  assertions?: number;
  skipped: { name: string; reason: string }[];
}

interface ImportEntry {
  name: string;
  content: string;
}

export default function PostmanImportModal({ open, projectId, onClose, onImported }: {
  open: boolean;
  projectId: number;
  onClose: () => void;
  onImported: (summary: PostmanImportSummary) => void;
}) {
  const { message } = AntApp.useApp();
  const [entries, setEntries] = useState<ImportEntry[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [importing, setImporting] = useState(false);

  const addFile = (file: { name: string; text: () => Promise<string> }) => {
    if (entries.length >= 20) {
      message.warning('单次最多导入 20 个文件');
      return;
    }
    if (entries.some((e) => e.name === file.name)) {
      message.warning(`文件 ${file.name} 已在列表中`);
      return;
    }
    file.text()
      .then((content) => setEntries((prev) => (prev.some((e) => e.name === file.name) ? prev : [...prev, { name: file.name, content }])))
      .catch(() => message.error(`读取 ${file.name} 失败`));
  };

  const submit = async () => {
    if (!entries.length) {
      message.warning('请先选择 Postman 导出的 JSON 文件');
      return;
    }
    setImporting(true);
    try {
      const { data } = await importPostman({ project_id: projectId, files: entries, overwrite });
      const summary = data as PostmanImportSummary;
      const parts = [`新增 ${summary.cases} 个`];
      if (summary.updated) parts.push(`更新 ${summary.updated} 个`);
      if (summary.assertions) parts.push(`转换断言 ${summary.assertions} 条`);
      message.success(`导入完成：用例 ${parts.join('、')}、环境 ${summary.environments} 个`);
      if (summary.skipped?.length) {
        message.warning(`${summary.skipped.length} 个文件未导入：${summary.skipped.map((s) => `${s.name}（${s.reason}）`).join('、')}`);
      }
      setEntries([]);
      onImported(summary);
      onClose();
    } catch (e: any) {
      message.error(errorText(e, '导入失败'));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      title="导入 Postman 集合 / 环境"
      open={open}
      onCancel={() => {
        setEntries([]);
        onClose();
      }}
      onOk={() => void submit()}
      okText="导入"
      cancelText="取消"
      confirmLoading={importing}
      width={520}
      destroyOnClose
    >
      <Upload.Dragger
        accept=".json,application/json"
        multiple
        showUploadList={false}
        beforeUpload={(file) => {
          addFile(file);
          return false;
        }}
      >
        <p className="ant-upload-drag-icon"><CloudUploadOutlined /></p>
        <p className="ant-upload-text">点击或拖入 Postman 导出的 JSON 文件</p>
        <p className="ant-upload-hint">支持集合（Collection v2.x）与环境（Environment）导出，可多选；请求内的 JS 脚本不会自动转换，会在用例描述中标注</p>
      </Upload.Dragger>
      <Checkbox checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} style={{ marginTop: 8 }}>
        同名请求覆盖更新（重新导入以补齐文件夹结构时勾选，不会新增副本）
      </Checkbox>
      {entries.length > 0 && (
        <div style={{ marginTop: 8, display: 'grid', gap: 4 }}>
          {entries.map((entry, index) => (
            <div key={`${entry.name}-${index}`} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
              <Tag color={entry.name.includes('environment') ? 'blue' : 'default'} style={{ marginRight: 0 }}>
                {entry.name.includes('environment') ? '环境' : 'JSON'}
              </Tag>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
              <Button size="small" type="text" danger onClick={() => setEntries((prev) => prev.filter((_, i) => i !== index))}>移除</Button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
