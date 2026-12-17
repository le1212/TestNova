/**
 * 接口测试域的文件夹树构建（共享给调试视图集合树与接口定义工作台左树）。
 * 数据源 = 列表行的 folder 路径（`a/b/c` 分层）+ 注册表里的空文件夹；
 * 排序与用例编号习惯一致：自然排序（00 < 01 < 02 < 02A < 03）。
 */
export interface FolderNode<T> {
  name: string;
  path: string;
  children: FolderNode<T>[];
  items: T[];
}

/** 文件夹与条目都按名称做自然排序。 */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
}

function sortTree<T>(nodes: FolderNode<T>[]): void {
  nodes.sort((a, b) => naturalCompare(a.name, b.name));
  for (const node of nodes) sortTree(node.children);
}

function sortItems<T>(nodes: FolderNode<T>[], nameOf: (item: T) => string): void {
  for (const node of nodes) {
    node.items.sort((a, b) => naturalCompare(nameOf(a), nameOf(b)));
    sortItems(node.children, nameOf);
  }
}

/** 按 folder 路径建树；registryFolders 里的空文件夹也会成节点，空 folder 的条目归根。 */
export function buildFolderTree<T>(
  items: T[],
  registryFolders: string[] = [],
  folderOf: (item: T) => string,
  nameOf: (item: T) => string,
): { folders: FolderNode<T>[]; rootItems: T[] } {
  const folders: FolderNode<T>[] = [];
  const nodes = new Map<string, FolderNode<T>>();
  const rootItems: T[] = [];
  const ensure = (path: string): FolderNode<T> => {
    const hit = nodes.get(path);
    if (hit) return hit;
    const segments = path.split('/');
    const parent = segments.length > 1 ? ensure(segments.slice(0, -1).join('/')) : null;
    const node: FolderNode<T> = { name: segments[segments.length - 1], path, children: [], items: [] };
    nodes.set(path, node);
    if (parent) parent.children.push(node);
    else folders.push(node);
    return node;
  };
  for (const folder of registryFolders) if (folder) ensure(folder);
  for (const item of items) {
    const folder = folderOf(item);
    if (folder) ensure(folder).items.push(item);
    else rootItems.push(item);
  }
  sortTree(folders);
  sortItems(folders, nameOf);
  rootItems.sort((a, b) => naturalCompare(nameOf(a), nameOf(b)));
  return { folders, rootItems };
}

/** 深度优先收集全部文件夹路径（供「新建时选目录」的下拉与移动弹窗复用）。 */
export function collectFolderPaths<T>(nodes: FolderNode<T>[], out: string[] = []): string[] {
  for (const node of nodes) {
    out.push(node.path);
    collectFolderPaths(node.children, out);
  }
  return out;
}
