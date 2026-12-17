/** 结构化证据编辑器：复现步骤/预期/实际/环境字段。 */
import { Form, Input, Select } from 'antd';
import { BROWSER_OPTIONS, DEVICE_OPTIONS, OS_OPTIONS, withLegacyOption } from '../../../entities/defect';

export default function StructuredEvidenceEditor({ modules = [], versions = [], projectName = '当前项目' }: { modules?: Array<{ id: number; name: string }>; versions?: Array<{ id: number; name: string }>; projectName?: string }) {
  const selectedOs = Form.useWatch('os');
  const selectedBrowser = Form.useWatch('browser');
  const selectedDevice = Form.useWatch('device');

  return <div className="defect-evidence-editor">
    <div className="defect-evidence-editor-grid">
      <Form.Item label="所属项目"><Input value={projectName} disabled /></Form.Item>
      <Form.Item name="module_id" label="所属模块"><Select allowClear showSearch optionFilterProp="label" options={modules.map((item) => ({ value: item.id, label: item.name }))} placeholder="选择所属模块" /></Form.Item>
      <Form.Item name="found_in_version_id" label="影响版本"><Select allowClear options={versions.map((item) => ({ value: item.id, label: item.name }))} placeholder="选择影响版本" /></Form.Item>
    </div>
    <div className="defect-evidence-editor-grid">
      <Form.Item name="steps" label="复现步骤" rules={[{ required: true, message: '请填写复现步骤' }]}><Input.TextArea autoSize={{ minRows: 4, maxRows: 10 }} /></Form.Item>
      <Form.Item name="expected" label="预期结果"><Input.TextArea autoSize={{ minRows: 3, maxRows: 8 }} /></Form.Item>
      <Form.Item name="actual" label="实际结果"><Input.TextArea autoSize={{ minRows: 3, maxRows: 8 }} /></Form.Item>
      <Form.Item name="precondition" label="前置条件"><Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
      <Form.Item name="test_data" label="测试数据"><Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
    </div>
    <div className="defect-evidence-editor-grid">
      <Form.Item name="os" label="操作系统"><Select allowClear options={withLegacyOption(OS_OPTIONS, selectedOs)} placeholder="选择操作系统" /></Form.Item>
      <Form.Item name="browser" label="浏览器 / 客户端"><Select allowClear options={withLegacyOption(BROWSER_OPTIONS, selectedBrowser)} placeholder="选择浏览器或客户端" /></Form.Item>
      <Form.Item name="device" label="设备"><Select allowClear options={withLegacyOption(DEVICE_OPTIONS, selectedDevice)} placeholder="选择设备" /></Form.Item>
      <Form.Item name="build_version" label="构建版本"><Input /></Form.Item>
    </div>
    <Form.Item name="remark" label="备注"><Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
    <div className="defect-evidence-editor-grid">
    </div>
  </div>;
}

