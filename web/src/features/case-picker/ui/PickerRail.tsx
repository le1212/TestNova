/** 用例挑选左侧导航：关键词搜索与模块树（含可选数）。 */
import { Input, Tree } from 'antd';

type PickerRailProps = {
  keyword: string;
  setKeyword: (value: string) => void;
  moduleKey: number | null;
  setModuleKey: (value: number | null) => void;
  baseAddableCount: number;
  treeNodes: any[];
  moduleList: any[];
};

export default function PickerRail({
  keyword,
  setKeyword,
  moduleKey,
  setModuleKey,
  baseAddableCount,
  treeNodes,
  moduleList,
}: PickerRailProps) {
  return (
    <div className="vcp-rail">
      <Input.Search allowClear placeholder="搜索编号或标题" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
      <div className={`vcp-tree-all${moduleKey ? '' : ' is-active'}`} onClick={() => setModuleKey(null)}>
        <span>全部模块</span>
        <span className={`vcp-tree-count${baseAddableCount ? '' : ' is-zero'}`}>{baseAddableCount}</span>
      </div>
      <div className="vcp-tree-scroll">
        <Tree
          key={`vcp-tree-${moduleList.length}`}
          blockNode
          treeData={treeNodes}
          selectedKeys={moduleKey ? [moduleKey] : []}
          onSelect={(keys) => setModuleKey(keys.length ? Number(keys[0]) : null)}
          defaultExpandedKeys={moduleList.filter((item) => !item.parent_id).map((item) => item.id)}
        />
      </div>
    </div>
  );
}
