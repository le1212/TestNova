/** 新建缺陷页的粘贴识别与模板弹层：与表单状态解耦，只通过回调回填。 */
import { Input, Modal, Button } from 'antd';
import { RobotOutlined, SnippetsOutlined } from '@ant-design/icons';
import { AiCaseParseDrawer } from '../../ai';
import type { PastedDefectFields } from '../../../entities/defect';

interface Props {
  projectId: number;
  pasteModalOpen: boolean;
  pasteDraft: string;
  templateModal: { open: boolean; name: string };
  savingTemplate: boolean;
  aiParseOpen: boolean;
  aiInitialText: string;
  onPasteDraftChange: (value: string) => void;
  onPasteClose: () => void;
  onLocalFill: () => void;
  onAiFill: () => void;
  onAiClose: () => void;
  onAiApply: (fields: PastedDefectFields) => void;
  getPageContext: () => Record<string, unknown>;
  onTemplateNameChange: (name: string) => void;
  onTemplateClose: () => void;
  onTemplateSave: () => void;
}

export default function DefectCreateModals({
  projectId,
  pasteModalOpen,
  pasteDraft,
  templateModal,
  savingTemplate,
  aiParseOpen,
  aiInitialText,
  onPasteDraftChange,
  onPasteClose,
  onLocalFill,
  onAiFill,
  onAiClose,
  onAiApply,
  getPageContext,
  onTemplateNameChange,
  onTemplateClose,
  onTemplateSave,
}: Props) {
  return (
    <>
      <Modal
        title="粘贴识别缺陷内容"
        className="case-paste-modal"
        open={pasteModalOpen}
        onCancel={onPasteClose}
        width={560}
        footer={[
          <Button key="cancel" onClick={onPasteClose}>取消</Button>,
          <Button key="ai" type="primary" icon={<RobotOutlined />} disabled={!pasteDraft.trim()} onClick={onAiFill}>AI 识别</Button>,
          <Button key="local" icon={<SnippetsOutlined />} disabled={!pasteDraft.trim()} onClick={onLocalFill}>本地识别</Button>,
        ]}
      >
        <Input.TextArea
          rows={12}
          value={pasteDraft}
          onChange={(event) => onPasteDraftChange(event.target.value)}
          placeholder={'在此粘贴缺陷文本，例如：\n缺陷标题：提交订单按钮无响应\n严重程度：严重\n优先级：P1\n【复现步骤】\n1. 进入确认订单页…\n2. 点击提交订单…\n预期结果：\n订单创建成功并跳转\n实际结果：\n按钮无响应，控制台报 500\n操作系统：Windows 11\n浏览器：Chrome'}
        />
      </Modal>
      <Modal
        title="存为缺陷模板"
        open={templateModal.open}
        confirmLoading={savingTemplate}
        onCancel={onTemplateClose}
        onOk={onTemplateSave}
        okText="保存模板"
        cancelText="取消"
      >
        <Input
          value={templateModal.name}
          placeholder="模板名称，如：环境问题 / 性能缺陷"
          onChange={(event) => onTemplateNameChange(event.target.value)}
          onPressEnter={onTemplateSave}
        />
        <div className="muted" style={{ marginTop: 8 }}>标题与问题描述不入模板。</div>
      </Modal>
      <AiCaseParseDrawer
        open={aiParseOpen}
        projectId={projectId}
        parseDomain="defect"
        onClose={onAiClose}
        onApply={(fields) => onAiApply(fields as PastedDefectFields)}
        getPageContext={getPageContext}
        initialText={aiInitialText}
      />
    </>
  );
}
