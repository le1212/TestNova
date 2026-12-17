/** 需求管理：需求文档 → 需求点 → 测试点 → 用例的追溯与覆盖控制台。
 *  信息架构按"缺口驱动"组织：驾驶舱看缺口 → 需求点列表定位 → 就地展开追溯链 → 工作台补齐。 */
import { Button, Space, App as AntApp, Upload, Tooltip } from 'antd';
import { PlusOutlined, UploadOutlined } from '@ant-design/icons';

import { GrokBall, GROK_EMOTION, PageFrame } from '../../../shared/ui';

import MindMap from './MindMap';

import RequirementPointExpanded from './RequirementPointExpanded';
import RequirementPointsTable from './RequirementPointsTable';
import RequirementCoverageHeader from './RequirementCoverageHeader';
import { useRequirementsCore } from '../model/useRequirementsCore';
import { useRequirementsPointTools } from '../model/useRequirementsPointTools';
import { useRequirementsDocTools } from '../model/useRequirementsDocTools';
import { useRequirementsViewCallbacks } from '../model/useRequirementsViewCallbacks';
import RequirementsPanes from './RequirementsPanes';
import RequirementsDialogs from './RequirementsDialogs';
import KeywordSearchInput from './KeywordSearchInput';

export default function Requirements() {
  const core = useRequirementsCore();
  const tools = useRequirementsPointTools(core);
  const docTools = useRequirementsDocTools(core, tools);
  const ctx = { ...core, ...tools, ...docTools };
  const viewCb = useRequirementsViewCallbacks(ctx);
  const view = { ...ctx, ...viewCb };

  const {
    setAiDrawerOpen,
    importing,
    importFile,
    createDoc,
  } = view;

  return (
    <PageFrame className="requirements-page" title="需求管理" actions={<Space wrap>
          <Tooltip title="AI 助手：基于当前页面问答与检索"><Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => setAiDrawerOpen(true)} /></Tooltip>
          <Upload accept=".xlsx,.xls,.yaml,.yml,.csv,.md,.txt" showUploadList={false} beforeUpload={importFile}>
            <Button icon={<UploadOutlined />} loading={importing}>导入需求</Button>
          </Upload>
          <Button type="primary" icon={<PlusOutlined />} onClick={createDoc}>新建需求</Button>
        </Space>}>

      <RequirementsPanes view={view} />
      <RequirementsDialogs view={view} />
    </PageFrame>
  );
}
