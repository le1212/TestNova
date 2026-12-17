/** 新建缺陷的模块树状态：三级路径联动、执行记录带入的 module_id 回显。 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchProjectModules } from '../api/createClient';

export function useDefectModules(projectId: number | undefined, executionContext: any) {
  const [moduleTree, setModuleTree] = useState<any[]>([]);
  const [moduleNames, setModuleNames] = useState(['', '', '']);
  const level1ConfirmedRef = useRef(false);

  useEffect(() => {
    if (!projectId) return;
    fetchProjectModules(projectId).then((data) => setModuleTree(data || [])).catch(() => setModuleTree([]));
  }, [projectId]);

  // 执行记录带入的 module_id 解析成三级路径回显
  useEffect(() => {
    const id = Number(executionContext?.module_id ?? executionContext?.snapshot?.module_id) || 0;
    if (!id || !moduleTree.length) return;
    let cur = moduleTree.find((item) => item.id === id);
    const names: string[] = [];
    while (cur) {
      names.unshift(cur.name);
      cur = moduleTree.find((item) => item.id === cur!.parent_id);
    }
    setModuleNames(names.slice(0, 3));
  }, [executionContext, moduleTree]);

  /** 三级模块选项：逐级联动，未选上级时下级禁用（与用例编辑页同源） */
  const moduleOptions = useMemo(() => {
    const top = moduleTree.filter((item) => !item.parent_id);
    const first = top.find((item) => item.name.toLowerCase() === moduleNames[0].trim().toLowerCase());
    const second = first ? moduleTree.find((item) => item.parent_id === first.id && item.name.toLowerCase() === moduleNames[1].trim().toLowerCase()) : null;
    return [
      top,
      first ? moduleTree.filter((item) => item.parent_id === first.id) : [],
      second ? moduleTree.filter((item) => item.parent_id === second.id) : [],
    ].map((items) => items.map((item) => ({ value: item.name, label: `${item.name}${item.code ? ` · ${item.code}` : ''}` })));
  }, [moduleTree, moduleNames]);

  const setModuleName = (level: number, value: string) => setModuleNames((current) => current.map((name, index) => index < level ? name : index === level ? value : ''));

  return { moduleTree, moduleNames, setModuleNames, moduleOptions, setModuleName, level1ConfirmedRef };
}
