/**
 * XDpacks 离线标注包解析：data.js 以 JSONP 形式包装（`xdpacks_com({...})`），
 * 剥壳后即 Adobe XD 文档模型 JSON。本模块只做纯解析与画板清单提取，不碰文件系统与数据库。
 */
export interface XdpacksArtboard {
  /** 画板名，如「首页-商品详情-确认数量-订单确认」 */
  name: string;
  /** 画板 GUID，切图文件名为 assets/<guid>.png 与 assets/<guid>-icon.png */
  guid: string;
  width: number;
  height: number;
}

export interface XdpacksPackage {
  name: string;
  artboards: XdpacksArtboard[];
}

export class XdpacksParseError extends Error {}

/** 剥掉 JSONP 包装（`xdpacks_com(` 前缀与 `)` 结尾，容忍尾部分号/空白）。 */
export function unwrapXdpacksJsonp(raw: string): unknown {
  const text = raw.trim();
  const prefix = 'xdpacks_com(';
  if (!text.startsWith(prefix) || !text.endsWith(')')) {
    throw new XdpacksParseError('data.js 不是预期的 xdpacks_com(...) JSONP 格式');
  }
  const inner = text.slice(prefix.length, text.length - 1).trim().replace(/;$/, '');
  try {
    return JSON.parse(inner);
  } catch (error) {
    throw new XdpacksParseError(`data.js JSON 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从文档模型提取画板清单：只收有名称/GUID 的顶层画板，宽高缺失按 0 处理。 */
export function parseXdpacksPackage(raw: string): XdpacksPackage {
  const doc = unwrapXdpacksJsonp(raw);
  if (!isRecord(doc) || !Array.isArray(doc.artboards)) {
    throw new XdpacksParseError('data.js 缺少 artboards 数组，不是 XDpacks 设计标注包');
  }
  const artboards: XdpacksArtboard[] = [];
  for (const item of doc.artboards) {
    if (!isRecord(item)) continue;
    const guid = typeof item.id === 'string' ? item.id.trim() : '';
    if (!guid) continue;
    const name = typeof item.n === 'string' && item.n.trim() ? item.n.trim() : `画板 ${artboards.length + 1}`;
    const width = typeof item.w === 'number' && Number.isFinite(item.w) ? Math.round(item.w) : 0;
    const height = typeof item.h === 'number' && Number.isFinite(item.h) ? Math.round(item.h) : 0;
    artboards.push({ name, guid, width, height });
  }
  if (!artboards.length) throw new XdpacksParseError('XDpacks 包内没有可识别的画板');
  return { name: typeof doc.name === 'string' && doc.name.trim() ? doc.name.trim() : '未命名原型', artboards };
}
