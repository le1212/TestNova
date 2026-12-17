/** 用例编辑器弹层：粘贴识别与 AI 助手回填。 */
import { Button, Input, Modal } from 'antd';
import { RobotOutlined, SnippetsOutlined } from '@ant-design/icons';
import { AiCaseParseDrawer } from '../../ai';

interface Props {
  projectId: number;
  pasteModalOpen: boolean;
  pasteDraft: string;
  aiParseOpen: boolean;
  aiInitialText: string;
  onPasteDraftChange: (value: string) => void;
  onPasteClose: () => void;
  onLocalFill: () => void;
  onAiFill: () => void;
  onAiClose: () => void;
  onAiApply: (fields: any) => void;
  getPageContext: () => Record<string, unknown>;
}

export default function CaseEditorModals({
  projectId,
  pasteModalOpen,
  pasteDraft,
  aiParseOpen,
  aiInitialText,
  onPasteDraftChange,
  onPasteClose,
  onLocalFill,
  onAiFill,
  onAiClose,
  onAiApply,
  getPageContext,
}: Props) {
  return (
    <>
      <Modal
        title="粘贴识别用例内容"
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
          placeholder={'在此粘贴用例文本，例如：\n### 用例 YK-EM-EDT-04 仅修改性别时其它字段保持不变\n所属模块：门店端 > 员工管理 > 编辑员工\n优先级：P2\n前置条件：\n1. 门店端账号已登录…\n操作步骤：\n1. 进入编辑页…\n预期结果：\n1. 保存成功…'}
        />
      </Modal>
      <AiCaseParseDrawer
        open={aiParseOpen}
        projectId={projectId}
        initialText={aiInitialText}
        onClose={onAiClose}
        onApply={onAiApply}
        getPageContext={getPageContext}
      />
    </>
  );
}
