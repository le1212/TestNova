/**
 * Xmind 思维导图导入解析（对标 MeterSphere / 禅道「Xmind 导入用例」通行能力）。
 * 输出与 xlsx/csv 解析器同一 ParsedFile 契约（caseImport.ts），映射/试算/提交对来源格式无感知。
 *
 * 格式规则以本机真实文件实证为准（zen 格式，2026-11 核实）：
 * - .xmind 是 zip 包：主数据在 content.json；content.xml 是 legacy 兼容副本且已过期，忽略。
 * - content.json 顶层是数组（多画布 sheet），sheet.rootTopic 起树，分支在 children.attached[]。
 * - 节点取 title；titleUnedited:true 或空标题 = 未编辑的默认占位节点，跳过；
 *   attributedTitle 是富文本副本（text 与 title 同值），不解析。
 * - labels/notes/markers 在实测样本未使用：v1 不解析（markerId priority-* 映射留后续）。
 *
 * 拍平约定（命中既有 FIELD_ALIASES，零映射配置直接可用）：
 * - 叶子节点（无子分支）= 一条用例：「用例标题」列。
 * - 叶子到根的祖先标题（跳过根节点）=「所属模块」路径（/ 连接）。
 * - 优先级/类型从标题文本提取（复用 mapPriorityDetail/mapTypeDetail 与 P[0-3] 先例），提取后从标题剥离。
 * - 中间分支节点（有子分支）只参与模块路径，不产用例。
 */
import { collectFields, mapPriorityDetail, mapTypeDetail, type ParsedFile } from '../modules/cases/index.js';
import yauzl from 'yauzl';

/** xmind 单文件解压上限：content.json 文本远小于该值（实测 24KB），2MB 防异常内容。 */
const MAX_CONTENT_JSON_BYTES = 2 * 1024 * 1024;

interface XmindTopic {
  id?: string;
  title?: string;
  titleUnedited?: boolean;
  children?: { attached?: XmindTopic[] } | null;
}

/** 从 buffer 中读取 zip 内单条目为 Buffer（yauzl.fromBuffer，只读不落盘）。 */
function readZipEntry(zipBuffer: Buffer, entryName: string, maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err || !zipfile) return reject(new Error(`不是有效的 xmind 文件（zip 结构损坏）`));
      const entries: yauzl.Entry[] = [];
      zipfile.on('entry', (entry: yauzl.Entry) => {
        entries.push(entry);
        zipfile.readEntry();
      });
      zipfile.on('end', () => {
        const target = entries.find((entry) => entry.fileName.replace(/^\/+/, '') === entryName);
        if (!target) return resolve(null);
        if (target.uncompressedSize > maxBytes) return reject(new Error(`xmind 内容文件超出大小上限（${maxBytes} 字节）`));
        zipfile.openReadStream(target, (streamErr, stream) => {
          if (streamErr || !stream) return reject(new Error(`无法读取 xmind 内容文件（${streamErr?.message || '流打开失败'}）`));
          const chunks: Buffer[] = [];
          let total = 0;
          stream.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              stream.destroy();
              return reject(new Error(`xmind 内容文件超出大小上限（${maxBytes} 字节）`));
            }
            chunks.push(chunk);
          });
          stream.on('end', () => resolve(Buffer.concat(chunks)));
          stream.on('error', (readError) => reject(new Error(`xmind 内容读取失败（${readError.message}）`)));
        });
      });
      zipfile.on('error', (zipError) => reject(new Error(`xmind 文件损坏（${zipError.message}）`)));
      zipfile.readEntry();
    });
  });
}

/** 标题文本 → {title, priority, type}：从标题中提取 P0-P3 / 高中低与类型关键词并剥离标记。 */
function extractFieldsFromTitle(rawTitle: string): { title: string; priority: string; priorityCoerced: boolean; type: string; typeCoerced: boolean } {
  let text = rawTitle.trim();
  let priority = '';
  // 括号/方括号内的显式优先级标记优先（如「搜索校验（P0）」「[P1] 边界」「登录校验（高）」）：
  // 采纳 mapPriorityDetail 的结果（含中文词 coerced 值，与 xlsx 管线口径一致），并把整个括号段从标题剥离
  const bracketMatch = text.match(/[(\[（【]([^)\]】】]{1,10})[)\]）】]/);
  if (bracketMatch && bracketMatch.index != null) {
    const detail = mapPriorityDetail(bracketMatch[1]);
    if (!detail.coerced || /^P[0-3]$/.test(bracketMatch[1].trim().toUpperCase()) || /^[高中低]$/.test(bracketMatch[1].trim())) {
      priority = detail.value;
      text = (text.slice(0, bracketMatch.index) + ' ' + text.slice(bracketMatch.index + bracketMatch[0].length)).trim();
    }
  }
  if (!priority) {
    // 全文扫 P0-P3（如「核心功能测试（P0/P1核心）」里的 P0）
    const pMatch = text.match(/P[0-3]/);
    if (pMatch) {
      priority = pMatch[0];
      text = text.replace(pMatch[0], ' ');
    }
  }
  const typeDetail = mapTypeDetail(text);
  // 清理剥离标记后残留的空括号段（如「（P0核心）」剥掉 P0 剩「（核心）」中的分隔符壳）与多余空白
  const cleaned = text
    .replace(/[(\[（【]\s*[/、,，\s]*[)\]）】]/g, '')
    // 「（P0核心）」剥掉 P0 后剩「（ 核心）」：括号内首尾空白随壳清理
    .replace(/[(\[（【]\s+([^)\]】】]*[^\s)\]】】])\s*[)\]）】]/g, '（$1）')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return {
    title: cleaned || rawTitle.trim(),
    priority: priority || mapPriorityDetail('').value,
    priorityCoerced: !priority,
    type: typeDetail.value,
    typeCoerced: typeDetail.coerced,
  };
}

/** 深度优先拍平一棵 topic 树：叶子产用例行，分支节点只累积模块路径。 */
function flattenTopicTree(
  topic: XmindTopic,
  ancestors: string[],
  inherited: { priority: string; type: string },
  rows: Record<string, any>[],
  issues: { row: number; message: string }[],
  depth: number = 0,
): void {
  // 深度上限：20MB zip 可携带 20 万层嵌套 JSON，递归万层即栈溢出（RangeError 穿透 async 路由会悬挂请求）
  if (depth > 200) {
    issues.push({ row: rows.length + 1, message: '脑图层级超过 200 层上限，更深分支已忽略' });
    return;
  }
  const title = String(topic?.title ?? '').trim();
  const unedited = topic?.titleUnedited === true;
  if (!title || unedited) return;
  const children = topic.children?.attached ?? [];
  const pathSegments = [...ancestors, title];
  if (!children.length) {
    const fields = extractFieldsFromTitle(title);
    // 叶子自身无标记时继承祖先分支上的优先级/类型（真实脑图习惯：P0 与「性能测试」等标在 L1/L2 大类标题上）
    const priority = fields.priorityCoerced && inherited.priority ? inherited.priority : fields.priority;
    const type = fields.typeCoerced && inherited.type ? inherited.type : fields.type;
    rows.push({
      '用例标题': fields.title,
      '所属模块': ancestors.join('/'),
      '优先级': priority,
      '用例类型': type,
      '前置条件': '',
      '复现步骤': '',
      '预期结果': '',
    });
    if (fields.priorityCoerced && !inherited.priority) issues.push({ row: rows.length, message: `「${title}」未识别到优先级标记，已按 P2 导入` });
    return;
  }
  // 分支节点自身的标记传给子树：自己的 title 提取出值（coerced=false）则下传，否则透传上层继承值
  const branchFields = extractFieldsFromTitle(title);
  const childInherited = {
    priority: branchFields.priorityCoerced ? inherited.priority : branchFields.priority,
    type: branchFields.typeCoerced ? inherited.type : branchFields.type,
  };
  for (const child of children) flattenTopicTree(child, pathSegments, childInherited, rows, issues, depth + 1);
}

/** content.json 文本 → ParsedFile（纯函数，单测主对象）。 */
export function parseXmindContent(jsonText: string): ParsedFile {
  const errors: { row: number; message: string }[] = [];
  const sheetInfo: string[] = [];
  // 剥 UTF-8 BOM（与其他解析器 parseCsv/parseYaml 同口径；部分工具保存的 json 带 BOM 会炸 JSON.parse）
  let data: unknown;
  try {
    data = JSON.parse(jsonText.replace(/^\uFEFF/, ''));
  } catch (error) {
    return { format: 'xmind', rawRows: [], fields: [], errors: [{ row: 0, message: `content.json 解析失败：${error instanceof Error ? error.message : '未知错误'}` }], sheetInfo: [] };
  }
  const sheets = Array.isArray(data) ? data : [data];
  const rows: Record<string, any>[] = [];
  for (let index = 0; index < sheets.length; index += 1) {
    const sheet = sheets[index] as { title?: string; rootTopic?: XmindTopic } | null;
    if (!sheet || typeof sheet !== 'object') continue;
    const sheetTitle = String(sheet.title || `画布${index + 1}`);
    const root = sheet.rootTopic;
    if (!root || typeof root !== 'object') {
      sheetInfo.push(`「${sheetTitle}」没有主题节点，已跳过`);
      continue;
    }
    const before = rows.length;
    flattenTopicTree(root, [], { priority: '', type: '' }, rows, errors);
    const produced = rows.length - before;
    if (produced > 0) sheetInfo.push(`「${sheetTitle}」解析出 ${produced} 条用例（根节点「${String(root.title || '').slice(0, 30)}」）`);
    else sheetInfo.push(`「${sheetTitle}」没有可导入的用例节点（空画布或全部为默认占位节点），已跳过`);
  }
  if (!rows.length) errors.push({ row: 0, message: `脑图中没有可导入的用例（约定：有子分支的节点=模块，末级节点=用例标题）。${sheetInfo.join('；')}` });
  return { format: 'xmind', rawRows: rows, fields: collectFields(rows), errors, sheetInfo };
}

/** xmind 文件入口（parseFile 扩展名分派调用）：解 zip → 读 content.json → 拍平。 */
export async function parseXmindBuffer(buffer: Buffer): Promise<ParsedFile> {
  let contentBuffer: Buffer | null;
  try {
    contentBuffer = await readZipEntry(buffer, 'content.json', MAX_CONTENT_JSON_BYTES);
  } catch (error) {
    return { format: 'xmind', rawRows: [], fields: [], errors: [{ row: 0, message: error instanceof Error ? error.message : 'xmind 解析失败' }], sheetInfo: [] };
  }
  if (!contentBuffer) {
    return { format: 'xmind', rawRows: [], fields: [], errors: [{ row: 0, message: 'xmind 文件中缺少 content.json（可能是 Xmind 8 旧版格式，请用新版 Xmind 另存后重试）' }], sheetInfo: [] };
  }
  try {
    return parseXmindContent(contentBuffer.toString('utf-8'));
  } catch (error) {
    // 深度上限兜底之外的意外异常（畸形树/超预期结构）：返回可读错误而非抛出——async 路由未捕获
    // rejection 会让请求悬挂到客户端超时
    return { format: 'xmind', rawRows: [], fields: [], errors: [{ row: 0, message: `xmind 解析失败：${error instanceof Error ? error.message : '未知错误'}` }], sheetInfo: [] };
  }
}
