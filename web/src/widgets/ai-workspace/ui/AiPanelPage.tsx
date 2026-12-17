/** AI 工作台：流式对话、工具调用轨迹、可复用任务和产物。 */
import { Tabs, Space, App as AntApp } from 'antd';
import { RobotOutlined, FileTextOutlined, LinkOutlined } from '@ant-design/icons';
import { copyText as copyToClipboard } from '../../../shared/lib/clipboard';

import AiMcpTab from './AiMcpTab';
import AiSkillsTab from './AiSkillsTab';
import { useAiWorkbench } from '../model/useAiWorkbench';
import AssistantTab from './AssistantTab';
import AssistantDialogs from './AssistantDialogs';


export default function AiPanel() {
  const wb = useAiWorkbench();
  const { tab, setTab } = wb;

  return (
    <div className={`ai-page ai-page-${tab}`} style={{ width: '100%' }}>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        style={{ flex: 1, minHeight: 0 }}
        items={[
          {
            key: 'assistant',
            label: <Space><RobotOutlined />AI 助手</Space>,
            children: <AssistantTab ctx={wb} />,
          },
          {
            key: 'mcp',
            label: <Space><LinkOutlined />MCP 服务</Space>,
            children: <AiMcpTab />,
          },
          {
            key: 'skills',
            label: <Space><FileTextOutlined />Skills</Space>,
            children: <AiSkillsTab />,
          },
        ]}
      />

      {/* 提取测试点 */}
      <AssistantDialogs ctx={wb} />
    </div>
  );
}
