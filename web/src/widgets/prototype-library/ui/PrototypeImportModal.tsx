/** 原型导入弹窗：zip / 散图 / 在线链接 / 共享目录 / Figma 五种来源的表单外壳。 */
import { App as AntApp, Form, Input, Modal, Segmented, Space, Upload } from 'antd';
import { InboxOutlined, PictureOutlined } from '@ant-design/icons';
import type { FormInstance } from 'antd';
import { UPLOAD_MAX_MB } from '../../../shared/api/client';

export type ImportType = 'zip' | 'images' | 'link' | 'dir' | 'figma';

export interface ImportFormValues {
  name?: string;
  version_label?: string;
  link_url?: string;
  note?: string;
  dir_path?: string;
  /** 目录导入监视模式：子目录关键词（可选，填了则目录路径视为父级目录） */
  sync_keyword?: string;
  /** Figma 文件链接或裸 key */
  file_input?: string;
  /** 可选节点 id：指定后只导入该节点的子画板 */
  node_id?: string;
}

interface Props {
  open: boolean;
  importing: boolean;
  importType: ImportType;
  onImportTypeChange: (value: ImportType) => void;
  form: FormInstance<ImportFormValues>;
  zipFile: File | null;
  onZipFileChange: (file: File | null) => void;
  imageFiles: File[];
  onImageFilesChange: (_files: File[]) => void;
  isAdmin: boolean;
  onCancel: () => void;
  onOk: () => void;
}

export default function PrototypeImportModal({
  open,
  importing,
  importType,
  onImportTypeChange,
  form,
  zipFile,
  onZipFileChange,
  imageFiles,
  onImageFilesChange,
  isAdmin,
  onCancel,
  onOk,
}: Props) {
  const { message } = AntApp.useApp();
  return (
    <Modal
      title="导入原型"
      open={open}
      onCancel={onCancel}
      onOk={onOk}
      confirmLoading={importing}
      okText={importType === 'link' ? '登记' : '导入'}
      destroyOnClose
      width={520}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Segmented
          block
          value={importType}
          onChange={(value) => onImportTypeChange(value as ImportType)}
          options={[
            { value: 'zip', label: 'zip 包' },
            { value: 'images', label: '散图' },
            { value: 'link', label: '在线链接' },
            { value: 'dir', label: '目录' },
            { value: 'figma', label: 'Figma', disabled: !isAdmin },
          ]}
        />
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="原型名称" rules={importType === 'images' || importType === 'link' ? [{ required: true, message: '请填写名称' }] : undefined}>
            <Input placeholder={importType === 'zip' ? '留空则使用包内设计名' : '例如：灵犀百货-小程序'} />
          </Form.Item>
          {importType === 'zip' && (
            <Form.Item label="zip 包" required>
              <Upload.Dragger
                accept=".zip"
                maxCount={1}
                beforeUpload={(file) => {
                  if (file.size > UPLOAD_MAX_MB * 1024 * 1024) {
                    message.error(`文件超过 ${UPLOAD_MAX_MB}MB 限制`);
                    return Upload.LIST_IGNORE;
                  }
                  onZipFileChange(file);
                  return false;
                }}
                onRemove={() => onZipFileChange(null)}
                fileList={zipFile ? [{ uid: 'zip', name: zipFile.name, size: zipFile.size } as any] : []}
              >
                <p className="ant-upload-drag-icon"><InboxOutlined /></p>
                <p className="ant-upload-text">点击或拖入 XDpacks 标注包 / 图片 zip</p>
              </Upload.Dragger>
            </Form.Item>
          )}
          {importType === 'images' && (
            <Form.Item label="图片" required>
              <Upload.Dragger
                accept="image/*"
                multiple
                beforeUpload={(_file, fileList) => {
                  onImageFilesChange(fileList);
                  return false;
                }}
                onRemove={(file) => onImageFilesChange(imageFiles.filter((_item, index) => `img-${index}` !== file.uid))}
                fileList={imageFiles.map((file, index) => ({ uid: `img-${index}`, name: file.name, size: file.size } as any))}
              >
                <p className="ant-upload-drag-icon"><PictureOutlined /></p>
                <p className="ant-upload-text">点击或拖入原型图片（每张图一个画板）</p>
              </Upload.Dragger>
            </Form.Item>
          )}
          {importType === 'link' && (
            <Form.Item name="link_url" label="链接地址" rules={[
              { required: true, message: '请填写链接' },
              { pattern: /^https?:\/\/.+/i, message: '必须以 http(s):// 开头' },
            ]}>
              <Input placeholder="https://lanhuapp.com/..." />
            </Form.Item>
          )}
          {importType === 'figma' && (
            <>
              <Form.Item name="file_input" label="Figma 文件链接或 key" rules={[{ required: true, message: '请填写 Figma 文件链接或 key' }]}>
                <Input placeholder="https://www.figma.com/design/xxxx/文件名 或裸文件 key" />
              </Form.Item>
              <Form.Item name="node_id" label="节点 ID">
                <Input placeholder="如 12-345 或 12:345——留空导入全部页面的顶层画板" />
              </Form.Item>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: '20px' }}>
                仅系统管理员可用。需先在「设置 → AI 配置 → Figma 集成」配置访问令牌（PAT）。
                每个顶层画板导出为一张画板图（最多 60 个），导入后可用「同步」从 Figma 拉取最新版本。
              </div>
            </>
          )}
          {importType === 'dir' && (
            <>
              <Form.Item name="dir_path" label="目录路径" rules={[{ required: true, message: '请填写目录路径' }]}>
                <Input placeholder="包目录或其父级目录，如 \\NAS\share\项目名\原型包目录" />
              </Form.Item>
              <Form.Item name="sync_keyword" label="子目录关键词">
                <Input placeholder="如：后台商家系统——填写后每次同步自动取最新子目录包" />
              </Form.Item>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: '20px' }}>
                仅系统管理员可用。校验规则与 zip 导入一致：XDpacks 包结构或图片集。
                填写关键词时目录路径视为父级目录，自动取关键词命中的最新子目录；之后「同步」按钮自动跟新包，无需改配置。
              </div>
            </>
          )}
          {(importType === 'zip' || importType === 'images' || importType === 'dir' || importType === 'figma') && (
            <Form.Item name="version_label" label="版本标签">
              <Input placeholder="例如：20260915 19.06" />
            </Form.Item>
          )}
          {importType === 'link' && (
            <Form.Item name="note" label="备注">
              <Input placeholder="如：V2 改版稿" />
            </Form.Item>
          )}
        </Form>
      </Space>
    </Modal>
  );
}
