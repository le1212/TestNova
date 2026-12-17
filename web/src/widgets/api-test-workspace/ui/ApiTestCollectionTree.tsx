/**
 * 接口测试工作台（对齐 Postman）：
 * - 主视图切换（Segmented，按项目记忆）：调试视图 | 接口定义视图（DefinitionWorkbench）
 * - 调试视图左侧栏三分区：集合（文件夹树，支持拖拽移动/重命名/删除）、环境、历史
 * - 调试工作区自上而下：请求标签栏（右侧环境选择 + 变量面板）→ 面包屑（集合 › 文件夹 › 请求 + 保存）→
 *   请求行（方法 + 地址 + 发送/仅发送）→ 页签（文档 | 参数 | 请求头 | 请求体 | 断言）
 * - 响应区：状态灯/耗时/大小、Pretty·Raw、行号 + JSON 语法高亮、断言 n/n、复制/下载/重发
 * - 快捷键：Ctrl+Enter 发送、Ctrl+S 保存；参数与请求头支持批量编辑（key:value 每行一条）
 */

import { Button, Dropdown, Input, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { CaretRightOutlined, DeleteOutlined, EditOutlined, FolderOpenOutlined, FolderOutlined, PlusOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, DangerConfirm } from '../../../shared/ui';
import { METHOD_COLOR } from '../../../entities/api-test';
import { ApiCase, FolderNode, TruncatedText } from '../model/apiTestShared';
export function ApiTestCollectionTree({ view }: { view: any }) {
  const { cases, dragOverPath, setDragOverPath, renameState, setRenameState, casesError, foldersError, registryFolders, setCreateFolderModal, setMoveModal, setRenameCaseModal, loadCases, loadFolders, folderCollapsed, toggleFolder, openRequestIn, onDropToFolder, commitFolderRename, removeFolder, openCase, project, tab, modal, folders, rootCases, deleteCase } = view;
  const caseContextMenu = (c: ApiCase): MenuProps => ({
    items: [
      { key: 'open', icon: <FolderOpenOutlined />, label: '打开' },
      { key: 'rename', icon: <EditOutlined />, label: '重命名' },
      { key: 'move', icon: <FolderOutlined />, label: '移动到…' },
      { type: 'divider' },
      { key: 'delete', icon: <DeleteOutlined />, label: '删除', danger: true },
    ],
    onClick: ({ key, domEvent }: { key: string; domEvent: { stopPropagation: () => void } }) => {
      domEvent.stopPropagation();
      if (key === 'open') openCase(c);
      if (key === 'rename') setRenameCaseModal({ open: true, caseId: c.id, name: c.name });
      if (key === 'move') setMoveModal({ open: true, kind: 'case', caseId: c.id, from: c.folder, target: c.folder });
      if (key === 'delete') {
        modal.confirm({ title: '删除该接口用例？', okText: '删除', cancelText: '取消', okType: 'danger', onOk: () => deleteCase(c.id) });
      }
    },
  });

  const renderCaseRow = (c: ApiCase, depth: number) => (
    <Dropdown key={c.id} menu={caseContextMenu(c)} trigger={['contextMenu']}>
      <div
        className={`api-case-item ${tab.caseId === c.id ? 'active' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        draggable
        onDragStart={(e: any) => e.dataTransfer.setData('text/api-case', String(c.id))}
        onClick={() => openCase(c)}
      >
        <span className="api-method" style={{ color: METHOD_COLOR[c.method] }}>{c.method}</span>
        <TruncatedText className="api-case-name text-ellipsis" text={c.name} hint={`${c.method} ${c.url}`} />
        <DangerConfirm title="删除该接口用例？" onConfirm={() => void deleteCase(c.id)}>
          <DeleteOutlined className="api-case-del" />
        </DangerConfirm>
      </div>
    </Dropdown>
  );

  const renderFolderNode = (node: FolderNode, depth: number): React.ReactNode => {
    const collapsed = folderCollapsed(node.path);
    if (renameState?.path === node.path) {
      return (
        <div className="api-tree-folder renaming" key={node.path} style={{ paddingLeft: 8 + depth * 14 }}>
          <FolderOutlined className="api-folder-icon" />
          <Input
            size="small"
            autoFocus
            value={renameState.value}
            onChange={(e: any) => setRenameState({ path: node.path, value: e.target.value })}
            onPressEnter={() => void commitFolderRename()}
            onBlur={() => void commitFolderRename()}
          />
        </div>
      );
    }
    const folderMenu: MenuProps = {
      items: [
        { key: 'newRequest', icon: <PlusOutlined />, label: '新建请求' },
        { key: 'newFolder', icon: <FolderOutlined />, label: '新建子文件夹' },
        { type: 'divider' },
        { key: 'rename', icon: <EditOutlined />, label: '重命名' },
        { key: 'move', icon: <FolderOpenOutlined />, label: '移动到…' },
        { type: 'divider' },
        { key: 'delete', icon: <DeleteOutlined />, label: '删除文件夹（请求移回集合根）', danger: true },
      ],
      onClick: ({ key, domEvent }: { key: string; domEvent: { stopPropagation: () => void } }) => {
        domEvent.stopPropagation();
        if (key === 'newRequest') openRequestIn(node.path);
        if (key === 'newFolder') setCreateFolderModal({ open: true, parent: node.path, name: '' });
        if (key === 'rename') setRenameState({ path: node.path, value: node.name });
        if (key === 'move') setMoveModal({ open: true, kind: 'folder', caseId: null, from: node.path, target: node.path.split('/').slice(0, -1).join('/') });
        if (key === 'delete') {
          modal.confirm({ title: `删除文件夹「${node.name}」？`, content: '其中的请求会移回集合根目录', okText: '删除', cancelText: '取消', okType: 'danger', onOk: () => removeFolder(node.path) });
        }
      },
    };
    return (
      <div key={node.path}>
        <Dropdown menu={folderMenu} trigger={['contextMenu']}>
          <div
            className={`api-tree-folder ${dragOverPath === node.path ? 'drag-over' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            draggable
            onDragStart={(e: any) => e.dataTransfer.setData('text/api-folder', node.path)}
            onClick={() => toggleFolder(node.path)}
            onDragOver={(e: any) => { e.preventDefault(); e.stopPropagation(); setDragOverPath(node.path); }}
            onDragLeave={() => setDragOverPath((path: any) => (path === node.path ? null : path))}
            onDrop={(e: any) => onDropToFolder(e, node.path)}
          >
          <CaretRightOutlined className={`api-caret ${collapsed ? '' : 'open'}`} />
          <FolderOutlined className="api-folder-icon" />
          <TruncatedText className="api-tree-name text-ellipsis" text={node.name} />
          <span className="api-folder-actions">
            <Tooltip title="重命名文件夹">
              <EditOutlined onClick={(e: any) => { e.stopPropagation(); setRenameState({ path: node.path, value: node.name }); }} />
            </Tooltip>
            <DangerConfirm title={`删除文件夹「${node.name}」？`} description="其中的请求会移回集合根目录" onConfirm={() => void removeFolder(node.path)}>
              <DeleteOutlined onClick={(e: any) => e.stopPropagation()} />
            </DangerConfirm>
          </span>
          </div>
        </Dropdown>
        {!collapsed && (
          <div>
            {node.children.map((child: any) => renderFolderNode(child, depth + 1))}
            {node.items.map((c: any) => renderCaseRow(c, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {folders.map((node: any) => renderFolderNode(node, 0))}
      {rootCases.map((c: any) => renderCaseRow(c, 0))}
      {foldersError && (cases.length || registryFolders.length) > 0 && (
        <div className="api-side-note" style={{ padding: '4px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span>{foldersError}</span>
          <Button size="small" type="link" onClick={() => void loadFolders()}>重试</Button>
        </div>
      )}
      {!cases.length && !registryFolders.length && (
        <div className="api-side-empty">
          {casesError || foldersError ? (
            <>
              <GrokBall emotion={GROK_EMOTION.confused} size={56} lite />
              <div>{casesError || foldersError}</div>
              <Button size="small" onClick={() => { void loadCases(); void loadFolders(); }}>重试</Button>
            </>
          ) : (
            <>
              <GrokBall emotion={GROK_EMOTION.happy} size={56} lite />
              <div>{project ? '暂无请求，点击「+」新建或导入 Postman 集合' : '请先选择项目'}</div>
            </>
          )}
        </div>
      )}
    </>
  );
}
