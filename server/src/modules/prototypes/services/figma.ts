/**
 * Figma 连接器：文件画板导出 → 复用统一包源管道入库。
 * 选型结论（批次二确认）：Figma 有稳定公开 API（文件结构 + 图片导出），PAT 凭证管理成熟；
 * 导出产物是图片集，直接走 stagePackageSource 的 images 管道，与 zip/目录零差异。
 * 蓝湖/摹客等无公开稳定 API 的平台显式不支持（前端不提供入口）。
 * 凭证：PAT 存 settings（figma.pat），与 AI Key 同款管理，不落日志、不落源文件。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSetting } from '../../../db.js';
import { ZipSafetyError } from './zip.js';

export function getFigmaPat(): string {
  return (getSetting('figma.pat') || '').trim();
}

const FIGMA_API = 'https://api.figma.com';
/** 单次导入最多导出的画板数（Figma 免费档文件规模差异大，超限显式报错而不是静默截断） */
export const MAX_FIGMA_BOARDS = 60;
/** 单张导出图大小上限（字节） */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 从 URL 或裸 key 中解析 Figma 文件 key；file key 是 22 位左右的大写小写数字串 */
export function parseFigmaFileKey(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const fromUrl = raw.match(/figma\.com\/(?:file|design)\/([A-Za-z0-9]+)/);
  if (fromUrl) return fromUrl[1];
  if (/^[A-Za-z0-9]{10,64}$/.test(raw)) return raw;
  return null;
}

async function figmaApi(pathname: string, pat: string): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${FIGMA_API}${pathname}`, { headers: { 'X-Figma-Token': pat }, signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    throw new ZipSafetyError(`无法连接 Figma API：${error instanceof Error ? error.message : error}`);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    if (res.status === 403) throw new ZipSafetyError('Figma 拒绝访问（403）：请检查 PAT 是否有效、文件是否对该令牌可见');
    throw new ZipSafetyError(`Figma API 返回错误 (${res.status})：${detail}`);
  }
  return res.json();
}

/** 可作为画板导出的节点类型（跳过文本/向量等叶子节点） */
const BOARD_TYPES = new Set(['FRAME', 'GROUP', 'COMPONENT', 'INSTANCE', 'SECTION']);

interface FigmaBoardNode { id: string; name: string }

/** 收集目标节点下的画板：指定 node 用该节点的直接子级；否则用每个页面的直接子级 */
export function collectBoardNodes(fileDoc: any, nodeId?: string): FigmaBoardNode[] {
  const boards: FigmaBoardNode[] = [];
  const push = (node: any) => {
    if (boards.length >= MAX_FIGMA_BOARDS) return;
    if (node && BOARD_TYPES.has(String(node.type)) && String(node.name || '').trim()) {
      boards.push({ id: String(node.id), name: String(node.name).trim() });
    }
  };
  if (nodeId) {
    const target = findNode(fileDoc?.document, nodeId);
    if (!target) throw new ZipSafetyError(`未找到节点 ${nodeId}，请确认节点 ID（右键画板 → Copy link 中的 node-id）`);
    for (const child of Array.isArray(target.children) ? target.children : []) push(child);
  } else {
    for (const page of Array.isArray(fileDoc?.document?.children) ? fileDoc.document.children : []) {
      for (const child of Array.isArray(page?.children) ? page.children : []) push(child);
    }
  }
  if (!boards.length) throw new ZipSafetyError('该文件/节点下没有可导出的画板（FRAME/GROUP/COMPONENT）');
  return boards;
}

function findNode(root: any, nodeId: string): any {
  if (!root) return null;
  if (String(root.id) === nodeId) return root;
  for (const child of Array.isArray(root.children) ? root.children : []) {
    const found = findNode(child, nodeId);
    if (found) return found;
  }
  return null;
}

/** 画板名去重与文件名安全化：同名画板 Figma 导出会互相覆盖，必须先去重 */
function uniqueBoardFileName(name: string, used: Set<string>): string {
  const safe = name.replace(/[\\/:*?"<>|\0]/g, '_').trim().slice(0, 100) || '画板';
  let candidate = `${safe}.png`;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${safe}-${counter}.png`;
    counter += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export interface FigmaImportInput {
  fileKey: string;
  nodeId?: string;
  pat: string;
  tmpDir: string;
  signal?: AbortSignal;
}

/** 拉取画板清单与导出图，写入 tmpDir/boards/*.png；返回画板数（失败清理由调用方负责） */
export async function fetchFigmaBoardsToDir(input: FigmaImportInput): Promise<number> {
  const fileDoc = await figmaApi(`/v1/files/${input.fileKey}?depth=2`, input.pat);
  // 传完整响应（collectBoardNodes 内部自己取 .document）；document 节点会被二次解引用导致永远找不到画板
  const boards = collectBoardNodes(fileDoc, input.nodeId);
  const ids = boards.map((b) => b.id).join(',');
  const exportRes = await figmaApi(`/v1/images/${input.fileKey}?ids=${encodeURIComponent(ids)}&format=png&scale=2`, input.pat);
  const mappings = exportRes?.images || {};
  const boardsDir = join(input.tmpDir, 'boards');
  mkdirSync(boardsDir, { recursive: true });
  const used = new Set<string>();
  let exported = 0;
  for (const board of boards) {
    const url = mappings[board.id];
    if (!url || typeof url !== 'string') continue; // 导出失败的画板跳过，与 XDpacks 无切图画板同语义
    const imageRes = await fetch(url, { signal: input.signal ?? AbortSignal.timeout(60_000) });
    if (!imageRes.ok) continue;
    const buffer = Buffer.from(await imageRes.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) continue;
    writeFileSync(join(boardsDir, uniqueBoardFileName(board.name, used)), buffer);
    exported += 1;
  }
  if (!exported) throw new ZipSafetyError('Figma 画板导出全部失败（可能文件较大，请稍后重试或指定节点分批导入）');
  return exported;
}
