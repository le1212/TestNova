/** 用例库左侧模块导航：勾选模块筛选用例（勾选即含其全部子模块，与服务端递归口径一致）。 */
import { memo, useEffect, useMemo, useState } from 'react';
import type { Key } from 'react';
import { Button, Empty, Input, Tooltip, Tree } from 'antd';
import { FolderOpenOutlined, MenuFoldOutlined, SearchOutlined } from '@ant-design/icons';
import type { ModuleTreeNode } from '../../../shared/api/client';

interface Props {
  tree: ModuleTreeNode[];
  checkedIds: number[];
  onCheck: (ids: number[]) => void;
  /** 是否勾选「未分类」（所属模块为空的用例），与模块勾选可叠加 */
  noModule?: boolean;
  onNoModuleToggle: (checked: boolean) => void;
  onManage: () => void;
  onCollapse: () => void;
  /** 收起时用 CSS 隐藏而不是卸载：避免每次展开都重建整棵模块树 */
  collapsed?: boolean;
}

function filterTree(nodes: ModuleTreeNode[], keyword: string): ModuleTreeNode[] {
  const hit = (node: ModuleTreeNode): ModuleTreeNode | null => {
    const children = (node.children || []).map(hit).filter(Boolean) as ModuleTreeNode[];
    if (!children.length && !node.title.toLowerCase().includes(keyword)) return null;
    return { ...node, children };
  };
  return nodes.map(hit).filter(Boolean) as ModuleTreeNode[];
}

function collectKeys(nodes: ModuleTreeNode[], out: number[] = []): number[] {
  for (const node of nodes) {
    out.push(Number(node.value));
    collectKeys(node.children || [], out);
  }
  return out;
}

/** 目标模块的祖先链，用于选中深链时自动展开到可见位置。 */
function ancestorPath(nodes: ModuleTreeNode[], target: number, trail: number[] = []): number[] | null {
  for (const node of nodes) {
    if (Number(node.value) === target) return trail;
    const found = ancestorPath(node.children || [], target, [...trail, Number(node.value)]);
    if (found) return found;
  }
  return null;
}

/** checkStrictly 时 onCheck 收到 { checked, halfChecked }；这里兼容两种形态，只取勾选项。 */
function checkedKeysOf(keys: Key[] | { checked?: Key[] }): Key[] {
  return (Array.isArray(keys) ? keys : keys.checked ?? []) as Key[];
}

/** memo：父页面的高频重渲染（表格测宽、选中、筛选）不该连带重建整棵 635 节点模块树。 */
export default memo(function CaseModuleNav({ tree, checkedIds, onCheck, noModule = false, onNoModuleToggle, onManage, onCollapse, collapsed = false }: Props) {
  const [keyword, setKeyword] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<number[]>([]);
  const visibleTree = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return query ? filterTree(tree, query) : tree;
  }, [tree, keyword]);

  // 默认只展开一级模块：项目可能有数百个模块，全量展开会让导航失去可用性。
  useEffect(() => {
    setExpandedKeys((current) => {
      const next = new Set(current.length ? current : tree.map((node) => Number(node.value)));
      for (const id of checkedIds) (ancestorPath(tree, Number(id)) || []).forEach((key) => next.add(key));
      return [...next];
    });
  }, [tree, checkedIds]);

  const treeExpandedKeys = useMemo(
    () => (keyword.trim() ? collectKeys(visibleTree) : expandedKeys),
    [keyword, visibleTree, expandedKeys],
  );

  const toggleCheck = (id: number) => {
    onCheck(checkedIds.includes(id) ? checkedIds.filter((item) => item !== id) : [...checkedIds, id]);
  };

  return (
    <aside className={`cases-nav${collapsed ? ' is-collapsed' : ''}`} aria-label="模块导航">
      <div className="cases-nav-head">
        <span className="cases-nav-heading" title="勾选模块筛选用例（含其全部子模块），可勾选多个">模块</span>
        <span className="cases-nav-head-tools">
          <Tooltip title="模块管理">
            <Button type="text" size="small" icon={<FolderOpenOutlined />} aria-label="模块管理" onClick={onManage} />
          </Tooltip>
          <Tooltip title="收起模块导航">
            <Button type="text" size="small" icon={<MenuFoldOutlined />} aria-label="收起模块导航" onClick={onCollapse} />
          </Tooltip>
        </span>
      </div>
      <div className="cases-nav-search">
        <Input size="small" allowClear prefix={<SearchOutlined />} placeholder="搜索模块" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
      </div>
      <div className="cases-nav-scroll">
        <button type="button" className={`cases-nav-all${checkedIds.length || noModule ? '' : ' is-active'}`} onClick={() => onCheck([])}>
          全部用例
        </button>
        <button type="button" className={`cases-nav-all${noModule ? ' is-active' : ''}`} title="所属模块为空的用例，可与模块勾选叠加" onClick={() => onNoModuleToggle(!noModule)}>
          未分类
        </button>
        {visibleTree.length ? (
          <Tree
            blockNode
            // checkStrictly 与服务端口径一致：勾选某个模块 = 该模块及其全部子模块，
            // 父子不联动，避免「视觉上取消了子模块、筛选仍包含它」的错位。
            checkable
            checkStrictly
            selectable={false}
            checkedKeys={checkedIds}
            onCheck={(keys) => onCheck(checkedKeysOf(keys).map(Number))}
            expandedKeys={treeExpandedKeys}
            onExpand={(keys) => setExpandedKeys(keys.map(Number))}
            treeData={visibleTree as any}
            titleRender={((node: ModuleTreeNode) => (
              <span className="cases-nav-label" title={node.title} onClick={() => toggleCheck(Number(node.value))}>{node.title}</span>
            )) as any}
          />
        ) : (
          <Empty className="cases-nav-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description={keyword ? '没有匹配的模块' : '还没有模块'} />
        )}
      </div>
    </aside>
  );
});
