/** 接口定义工作台：左侧接口目录树。 */
import { Button, Tooltip } from 'antd';
import { MenuFoldOutlined } from '@ant-design/icons';
import type { ReactNode } from 'react';
import type { ApiDefinition } from './definitionTypes';
import type { FolderNode } from '../../../entities/api-test';

export function DefinitionNav({ definitions, tree, selectedFolder, setSelectedFolder, collapsedFolders, setCollapsedFolders, navCollapsed, toggleNav, loadError, loadDefinitions, loading }: {
  definitions: ApiDefinition[];
  tree: { folders: FolderNode<ApiDefinition>[] };
  selectedFolder: string | null;
  setSelectedFolder: (_path: string | null) => void;
  collapsedFolders: Set<string>;
  setCollapsedFolders: (_updater: (_prev: Set<string>) => Set<string>) => void;
  navCollapsed: boolean;
  toggleNav: (_collapsed: boolean) => void;
  loadError: string;
  loadDefinitions: () => Promise<void> | void;
  loading: boolean;
}) {
  const countInFolder = (path: string) => (
    definitions.reduce((n, d) => (d.folder === path || d.folder.startsWith(`${path}/`) ? n + 1 : n), 0)
  );

  const renderNavNode = (node: FolderNode<ApiDefinition>, depth: number): ReactNode => {
    const collapsed = collapsedFolders.has(node.path);
    const active = selectedFolder === node.path;
    return (
      <div key={node.path}>
        <div
          className={`api-def-nav-node ${active ? 'is-active' : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => setSelectedFolder(active ? null : node.path)}
        >
          <span
            className={`api-def-nav-caret ${collapsed ? '' : 'open'}`}
            onClick={(event) => {
              event.stopPropagation();
              setCollapsedFolders((prev) => {
                const next = new Set(prev);
                if (next.has(node.path)) next.delete(node.path);
                else next.add(node.path);
                return next;
              });
            }}
          >
            ›
          </span>
          <span className="api-def-nav-name text-ellipsis" title={node.path}>{node.name}</span>
          <span className="api-def-nav-count">{countInFolder(node.path)}</span>
        </div>
        {!collapsed && node.children.map((child) => renderNavNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <aside className={`api-def-nav ${navCollapsed ? 'is-collapsed' : ''}`} aria-label="接口目录">
      <div className="api-def-nav-head">
        <span className="api-def-nav-heading">接口目录</span>
        <span className="api-def-nav-head-tools">
          <Tooltip title="收起接口目录">
            <Button type="text" size="small" icon={<MenuFoldOutlined />} aria-label="收起接口目录" onClick={() => toggleNav(true)} />
          </Tooltip>
        </span>
      </div>
      <div className="api-def-nav-scroll">
        <button
          className={`api-def-nav-node api-def-nav-all ${selectedFolder === null ? 'is-active' : ''}`}
          onClick={() => setSelectedFolder(null)}
        >
          <span className="api-def-nav-caret is-placeholder" />
          <span className="api-def-nav-name">全部</span>
          <span className="api-def-nav-count">{definitions.length}</span>
        </button>
        {loadError ? (
          <div className="api-def-nav-note">
            <span>{loadError}</span>
            <Button size="small" type="link" onClick={() => void loadDefinitions()}>重试</Button>
          </div>
        ) : tree.folders.map((node) => renderNavNode(node, 0))}
        {!loadError && !tree.folders.length && !loading && (
          <div className="api-def-nav-note">还没有目录，定义可归入「全部」</div>
        )}
      </div>
    </aside>
  );
}
