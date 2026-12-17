/**
 * 接口测试工作台（对齐 Postman）：
 * - 主视图切换（Segmented，按项目记忆）：调试视图 | 接口定义视图（DefinitionWorkbench）
 * - 调试视图左侧栏三分区：集合（文件夹树，支持拖拽移动/重命名/删除）、环境、历史
 * - 调试工作区自上而下：请求标签栏（右侧环境选择 + 变量面板）→ 面包屑（集合 › 文件夹 › 请求 + 保存）→
 *   请求行（方法 + 地址 + 发送/仅发送）→ 页签（文档 | 参数 | 请求头 | 请求体 | 断言）
 * - 响应区：状态灯/耗时/大小、Pretty·Raw、行号 + JSON 语法高亮、断言 n/n、复制/下载/重发
 * - 快捷键：Ctrl+Enter 发送、Ctrl+S 保存；参数与请求头支持批量编辑（key:value 每行一条）
 */

import { AutoComplete, Input, Modal, Select } from 'antd';
import { AiCaseParseDrawer } from '../../../features/ai';
import { collectFolderPaths } from '../../../entities/api-test';
import { AutomationEnvironmentManager } from '../../../features/automation-environment';
import { EnvVarsDrawer } from '../../../features/api-test-request';
import { PostmanImportModal } from '../../../features/api-test-import';
export function ApiTestDialogs({ view }: { view: any }) {
  const { cases, keyword, createFolderModal, setCreateFolderModal, folderBusy, moveModal, setMoveModal, renameCaseModal, setRenameCaseModal, aiOpen, setAiOpen, importOpen, setImportOpen, envManagerOpen, setEnvManagerOpen, environments, environment, saving, saveModal, setSaveModal, varsOpen, setVarsOpen, varsName, setEnvironment, loadCases, loadFolders, loadEnvironments, folderOptions, moveCaseTo, createFolderAt, reparentFolder, persistRenameCase, project, tab, folders, persistCreate } = view;
  return (
    <>
      <Modal
        title={tab.caseId ? '另存为接口请求' : '保存到集合'}
        open={saveModal.open}
        onCancel={() => setSaveModal((s: any) => ({ ...s, open: false }))}
        onOk={() => void persistCreate(saveModal.name, saveModal.description, saveModal.folder)}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        width={460}
        destroyOnClose
      >
        <div className="api-save-form">
          <label>
            <span>请求名称</span>
            <Input placeholder="例如：获取用户列表" value={saveModal.name} onChange={(e: any) => setSaveModal((s: any) => ({ ...s, name: e.target.value }))} />
          </label>
          <label>
            <span>文件夹</span>
            <AutoComplete
              value={saveModal.folder}
              options={folderOptions}
              onChange={(v: any) => setSaveModal((s: any) => ({ ...s, folder: String(v) }))}
              placeholder="留空 = 集合根目录，可输入「模块/子模块」"
              filterOption={(input: any, option: any) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
            />
          </label>
          <label>
            <span>描述</span>
            <Input.TextArea rows={2} value={saveModal.description} onChange={(e: any) => setSaveModal((s: any) => ({ ...s, description: e.target.value }))} />
          </label>
        </div>
      </Modal>

      <Modal
        title={createFolderModal.parent ? `在「${createFolderModal.parent}」下新建文件夹` : '新建文件夹'}
        open={createFolderModal.open}
        confirmLoading={folderBusy}
        onCancel={() => setCreateFolderModal((s: any) => ({ ...s, open: false }))}
        onOk={() => void createFolderAt()}
        okText="创建"
        cancelText="取消"
        width={420}
        destroyOnClose
      >
        <Input
          placeholder="文件夹名称"
          autoFocus
          value={createFolderModal.name}
          onChange={(e: any) => setCreateFolderModal((s: any) => ({ ...s, name: e.target.value }))}
          onPressEnter={() => void createFolderAt()}
        />
      </Modal>

      <Modal
        title={moveModal.kind === 'folder' ? '移动文件夹' : '移动接口用例'}
        open={moveModal.open}
        onCancel={() => setMoveModal((s: any) => ({ ...s, open: false }))}
        onOk={() => {
          if (moveModal.kind === 'case' && moveModal.caseId) void moveCaseTo(moveModal.caseId, moveModal.target);
          if (moveModal.kind === 'folder' && moveModal.from) void reparentFolder(moveModal.from, moveModal.target);
          setMoveModal((s: any) => ({ ...s, open: false }));
        }}
        okText="移动"
        cancelText="取消"
        width={440}
        destroyOnClose
      >
        <div className="api-save-form">
          <label>
            <span>目标位置</span>
            <Select
              value={moveModal.target || ''}
              onChange={(v: any) => setMoveModal((s: any) => ({ ...s, target: String(v) }))}
              options={[{ value: '', label: '集合根目录' }, ...collectFolderPaths(folders)
                .filter((p: any) => p !== moveModal.from && !p.startsWith(`${moveModal.from}/`))
                .map((p: any) => ({ value: p, label: p }))]}
            />
          </label>
        </div>
      </Modal>

      <Modal
        title="重命名接口用例"
        open={renameCaseModal.open}
        onCancel={() => setRenameCaseModal((s: any) => ({ ...s, open: false }))}
        onOk={() => void persistRenameCase()}
        okText="保存"
        cancelText="取消"
        width={420}
        destroyOnClose
      >
        <Input
          placeholder="用例名称"
          autoFocus
          value={renameCaseModal.name}
          onChange={(e: any) => setRenameCaseModal((s: any) => ({ ...s, name: e.target.value }))}
          onPressEnter={() => void persistRenameCase()}
        />
      </Modal>

      <EnvVarsDrawer
        open={varsOpen}
        projectId={project?.id}
        name={varsName}
        environments={environments}
        activeEnvironment={environment}
        onSetActive={setEnvironment}
        onClose={() => setVarsOpen(false)}
      />

      {/* 环境管理收口（一期）：复用既有 AutomationEnvironmentManager，接口测试域内直管环境 */}
      {project && (
        <AutomationEnvironmentManager
          open={envManagerOpen}
          projectId={project.id}
          onClose={() => { setEnvManagerOpen(false); void loadEnvironments(); }}
        />
      )}

      {project && (
        <PostmanImportModal
          open={importOpen}
          projectId={project.id}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            void loadCases();
            void loadFolders();
            void loadEnvironments();
          }}
        />
      )}

      {project && (
        <AiCaseParseDrawer
          open={aiOpen}
          projectId={project.id}
          onClose={() => setAiOpen(false)}
          getPageContext={() => ({
            page: 'api_test',
            selected_id: tab.caseId ?? undefined,
            selected_name: cases.find((item: any) => item.id === tab.caseId)?.name,
            keyword: keyword || undefined,
          })}
        />
      )}
    </>
  );
}
