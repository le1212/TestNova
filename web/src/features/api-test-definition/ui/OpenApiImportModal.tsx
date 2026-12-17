/** 接口定义工作台：OpenAPI 两步导入。 */
import type { ImportResult } from './definitionTypes';
import { useEffect, useState } from 'react';
import { App as AntApp, Button, Checkbox, Input, Modal, Space, Steps, Upload } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import { importOpenApi } from '../../../entities/api-test';
import { errorText } from '../../../shared/lib/errorText';

export interface OpenApiImportModalProps {
  open: boolean;
  projectId?: number;
  onClose: () => void;
  onImported: () => Promise<void> | void;
}

export function OpenApiImportModal({ open, projectId, onClose, onImported }: OpenApiImportModalProps) {
  const { message } = AntApp.useApp();
  const [step, setStep] = useState(0);
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [failedReason, setFailedReason] = useState('');

  useEffect(() => {
    if (open) {
      setStep(0);
      setContent('');
      setFileName('');
      setOverwrite(false);
      setResult(null);
      setFailedReason('');
    }
  }, [open]);

  const runImport = async () => {
    if (!content.trim()) {
      message.warning('请粘贴 OpenAPI/Swagger 文档内容或选择文件');
      return;
    }
    setImporting(true);
    setFailedReason('');
    try {
      const { data } = await importOpenApi({
        project_id: projectId,
        content,
        overwrite,
      });
      setResult(data);
      setStep(1);
      await onImported();
    } catch (error: any) {
      // 失败留在第一步并给出可修正的文案，不打断用户
      setFailedReason(errorText(error, '导入失败，请检查文档格式'));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      title="导入 OpenAPI / Swagger"
      open={open}
      onCancel={onClose}
      width={680}
      destroyOnClose
      footer={step === 0 ? (
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={importing} disabled={!content.trim()} onClick={() => void runImport()}>
            解析并导入
          </Button>
        </Space>
      ) : (
        <Button type="primary" onClick={onClose}>完成</Button>
      )}
    >
      <Steps
        size="small"
        current={step}
        items={[{ title: '选择文档' }, { title: '导入结果' }]}
        style={{ marginBottom: 16 }}
      />
      {step === 0 ? (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space size={12} align="center">
            <Upload
              accept=".json,.txt"
              beforeUpload={(file) => {
                file.text()
                  .then((text) => {
                    setContent(text);
                    setFileName(file.name);
                    setFailedReason('');
                  })
                  .catch(() => message.error('读取文件失败'));
                return false;
              }}
              showUploadList={false}
              maxCount={1}
            >
              <Button icon={<UploadOutlined />}>选择 JSON 文件</Button>
            </Upload>
            {fileName && <span className="api-def-import-file">{fileName}</span>}
          </Space>
          <Input.TextArea
            rows={10}
            spellCheck={false}
            placeholder='或直接粘贴 OpenAPI 3 / Swagger 2 的 JSON 文档内容（如 {"openapi": "3.0.0", "paths": {...}}）'
            value={content}
            onChange={(event) => {
              setContent(event.target.value);
              setFileName('');
              setFailedReason('');
            }}
          />
          {failedReason && <div className="api-def-import-error">{failedReason}</div>}
          <Checkbox checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)}>
            同方法同路径的定义已存在时更新名称与描述（否则跳过）
          </Checkbox>
        </Space>
      ) : (
        <div className="api-def-import-result">
          {result && (
            <>
              <div className="api-def-import-summary">
                <span>新建 <b>{result.created}</b></span>
                <span>更新 <b>{result.updated}</b></span>
                <span>跳过 <b>{result.skipped}</b></span>
                {result.unparsed !== undefined && <span>解析失败 <b>{result.unparsed}</b></span>}
                {result.total !== undefined && <span>共 <b>{result.total}</b> 条接口</span>}
              </div>
              <div className="muted">列表已刷新，可在 API 列表查看导入的定义。</div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
