/**
 * 生产静态资源服务。
 *
 * 构建期（web/vite.config.ts 的 tcm-precompress 插件）会为 js/css/html/svg 额外生成 .br/.gz
 * 兄弟文件，这里按 Accept-Encoding 直接发送预压缩产物，省掉运行时的压缩开销；
 * 未命中预压缩文件时退回原始文件（由 koa-compress 动态压缩）。
 */
import type { Middleware } from 'koa';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppContext, AppState } from './http/context.js';
import { reply } from './http/reply.js';

/** 需要预压缩的文本类资源，与 web/vite.config.ts 的 tcm-precompress 插件保持一致。 */
const PRECOMPRESSIBLE = new Set(['.js', '.css', '.html', '.svg']);

/** 单条路由的预加载清单：页面 chunk 及其静态依赖（js）与页面独有样式（css）。 */
interface RoutePreloadEntry {
  js: string[];
  css: string[];
}

interface RoutePreloadTable {
  exact: Map<string, RoutePreloadEntry>;
  /** 参数模式（如 /cases/:id）按静态段数量降序匹配，更具体的模式优先。 */
  patterns: Array<{ pattern: string; regex: RegExp; entry: RoutePreloadEntry }>;
}

/** 按磁盘指纹缓存的小文件读取：清单与 index.html 都可能被重新构建替换，指纹变了自动重读。 */
interface CachedFile {
  key: string;
  content: string;
}

function readCachedFile(dir: string, name: string, cache: CachedFile | null): CachedFile | null {
  try {
    const stats = statSync(join(dir, name));
    const key = `${stats.size}-${stats.mtimeMs}`;
    if (cache?.key === key) return cache;
    return { key, content: readFileSync(join(dir, name), 'utf8') };
  } catch {
    return null;
  }
}

/** 把路由模式（/cases/:id）编译成正则；:param 匹配单段路径，其余字符按字面量。 */
function compileRoutePattern(pattern: string): RegExp {
  const source = pattern
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${source}$`);
}

function countStaticSegments(pattern: string): number {
  return pattern.split('/').filter((segment) => segment && !segment.startsWith(':')).length;
}

/** 解析路由预加载清单（web/vite.config.ts 的 tcm-route-preload 插件生成）；缺失或损坏返回 null。 */
function parseRoutePreload(raw: string | null): RoutePreloadTable | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { routes?: Record<string, RoutePreloadEntry> };
    const table: RoutePreloadTable = { exact: new Map(), patterns: [] };
    for (const [pattern, entry] of Object.entries(parsed.routes ?? {})) {
      // 类型防御：清单被改坏时（如 js 变成字符串，length 仍为真值）直接丢弃该条目，
      // 否则会带着 TypeError 进入注入阶段，并按指纹缓存表现为该路由持续 500。
      if (!entry || !Array.isArray(entry.js) || !Array.isArray(entry.css)) continue;
      if (!entry.js.length && !entry.css.length) continue;
      if (pattern.includes(':')) table.patterns.push({ pattern, regex: compileRoutePattern(pattern), entry });
      else table.exact.set(pattern, entry);
    }
    table.patterns.sort((a, b) => countStaticSegments(b.pattern) - countStaticSegments(a.pattern));
    return table;
  } catch {
    return null;
  }
}

/** 去掉尾部斜杠后先查精确路由，再按具体度查参数模式。 */
function matchRoutePreload(table: RoutePreloadTable, pathname: string): RoutePreloadEntry | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
  return table.exact.get(normalized) ?? table.patterns.find((item) => item.regex.test(normalized))?.entry ?? null;
}

/** 把当前路由的 chunk 预加载注入 index.html：页面分包与入口脚本并行下载，消掉串行瀑布。 */
function injectPreloads(html: string, entry: RoutePreloadEntry): string {
  const links = [
    ...entry.js.map((file) => `<link rel="modulepreload" crossorigin href="/${file}">`),
    ...entry.css.map((file) => `<link rel="stylesheet" crossorigin href="/${file}">`),
  ].join('');
  return links ? html.replace('</head>', `${links}</head>`) : html;
}

/** 定位 web/dist：兼容从 server/src（tsx）与 server/dist（node）两种启动方式。 */
function resolveWebDist(): string | null {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const candidates = [
    resolve(here, '..', '..', 'web', 'dist'),
    resolve(process.cwd(), 'web', 'dist'),
    resolve(process.cwd(), '..', 'web', 'dist'),
  ];
  return candidates.find((dir) => existsSync(join(dir, 'index.html'))) ?? null;
}

/** 带内容哈希的构建产物可长期强缓存；index.html 等保持协商缓存，保证发版立即生效。 */
function cacheControlFor(dist: string, file: string): string {
  return file.startsWith(join(dist, 'assets') + sep)
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';
}

/** 按客户端声明的优先级挑选预压缩兄弟文件。 */
function pickPrecompressed(ctx: AppContext, file: string): { file: string; encoding: 'br' | 'gzip' } | null {
  if (!PRECOMPRESSIBLE.has(extname(file).toLowerCase())) return null;
  const accepted = ctx.acceptsEncodings('br', 'gzip', 'identity');
  const candidates = accepted === 'br'
    ? ['br', 'gzip'] as const
    : accepted === 'gzip'
      ? ['gzip'] as const
      : [];
  for (const encoding of candidates) {
    const candidate = `${file}.${encoding === 'gzip' ? 'gz' : 'br'}`;
    if (existsSync(candidate)) return { file: candidate, encoding };
  }
  return null;
}

/** 协商缓存判定：请求显式 no-cache 时不走 304；ETag 优先于 Last-Modified。 */
function isFresh(ctx: AppContext, etag: string, mtime: Date): boolean {
  if (/\bno-cache\b/i.test(ctx.get('cache-control'))) return false;
  const ifNoneMatch = ctx.get('if-none-match');
  if (ifNoneMatch) {
    return ifNoneMatch.split(',').some((tag) => {
      const value = tag.trim();
      return value === '*' || value === etag;
    });
  }
  const ifModifiedSince = ctx.get('if-modified-since');
  if (!ifModifiedSince) return false;
  const since = Date.parse(ifModifiedSince);
  return Number.isFinite(since) && Math.floor(mtime.getTime() / 1000) <= Math.floor(since / 1000);
}

interface ServeFileOptions {
  cacheControl: string;
  /** 预压缩产物按原始文件扩展名声明 Content-Type。 */
  typeFrom?: string;
  encoding?: 'br' | 'gzip';
}

/** 发送单个静态文件：显式 ETag/Last-Modified，命中条件请求返回 304。 */
function serveFile(ctx: AppContext, file: string, options: ServeFileOptions): void {
  const stats = statSync(file);
  const etag = `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
  ctx.set('Cache-Control', options.cacheControl);
  ctx.set('Vary', 'Accept-Encoding');
  ctx.set('ETag', etag);
  ctx.set('Last-Modified', stats.mtime.toUTCString());
  if (options.encoding) ctx.set('Content-Encoding', options.encoding);

  if (isFresh(ctx, etag, stats.mtime)) {
    ctx.status = 304;
    ctx.body = null;
    return;
  }

  ctx.type = extname(options.typeFrom ?? file);
  ctx.status = 200;
  // Koa 对 body=null 会强制 204 并删除 Content-Length；HEAD 需要与 GET 同头信息，
  // 用空字符串占位后显式回填真实长度（Koa 仅在缺省时才按 body 长度覆盖）。
  ctx.body = ctx.method === 'HEAD' ? '' : createReadStream(file);
  ctx.length = stats.size;
}

/**
 * 挂载前端静态资源与 SPA 路由回退。
 * 必须在 REST 路由之后注册：/api 与 /health 一律放行，交给后面的 404 处理。
 */
export function serveWeb(): Middleware<AppState, AppContext> {
  const dist = resolveWebDist();
  if (!dist) {
    console.log('[server] 未找到 web/dist，跳过静态资源服务（开发模式请访问 Vite：http://localhost:5173）');
    return async (_ctx, next) => next();
  }

  const indexHtml = join(dist, 'index.html');
  console.log(`[server] 前端静态资源目录：${dist}`);

  // index.html 与路由清单按指纹缓存，重新构建替换后自动重读；解析结果跟随清单指纹。
  const caches = { html: null as CachedFile | null, manifest: null as CachedFile | null };
  let parsedPreload: { key: string; table: RoutePreloadTable | null } | null = null;

  /** 响应 index.html：按当前路径注入该路由的 chunk 预加载；ETag 必须覆盖注入后的实际内容。 */
  const serveIndexHtml = (ctx: AppContext): void => {
    const template = readCachedFile(dist, 'index.html', caches.html);
    if (!template) {
      reply(ctx, 404, { error: 'Not Found' });
      return;
    }
    caches.html = template;
    const manifest = readCachedFile(dist, 'route-preload.json', caches.manifest);
    caches.manifest = manifest;
    const manifestKey = manifest?.key ?? 'none';
    if (parsedPreload?.key !== manifestKey) parsedPreload = { key: manifestKey, table: parseRoutePreload(manifest?.content ?? null) };
    const preload = parsedPreload.table ? matchRoutePreload(parsedPreload.table, ctx.path) : null;
    const body = preload ? injectPreloads(template.content, preload) : template.content;

    // 与 readCachedFile 同型的 TOCTOU：重建清空 dist 的瞬间文件可能已消失，走 404 而不是 500。
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(indexHtml);
    } catch {
      reply(ctx, 404, { error: 'Not Found' });
      return;
    }
    const etag = `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}-${Buffer.byteLength(body).toString(16)}"`;
    ctx.set('Cache-Control', 'no-cache');
    ctx.set('ETag', etag);
    ctx.set('Last-Modified', stats.mtime.toUTCString());
    if (isFresh(ctx, etag, stats.mtime)) {
      ctx.status = 304;
      ctx.body = null;
      return;
    }
    ctx.type = 'html';
    ctx.status = 200;
    ctx.body = ctx.method === 'HEAD' ? '' : body;
    ctx.length = Buffer.byteLength(body);
  };

  return async (ctx, next) => {
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD') return next();
    if (ctx.path.startsWith('/api/') || ctx.path === '/health') return next();

    let relative: string;
    try {
      relative = decodeURIComponent(ctx.path).replace(/^\/+/, '');
    } catch {
      reply(ctx, 400, { error: 'Bad Request' });
      return;
    }

    // 目录穿越防护：解析后的绝对路径必须仍位于 dist 内。
    const target = resolve(dist, relative);
    if (target !== dist && !target.startsWith(dist + sep)) {
      reply(ctx, 400, { error: 'Bad Request' });
      return;
    }

    const isFile = Boolean(relative) && existsSync(target) && statSync(target).isFile();
    if (isFile) {
      // /index.html 直达也走注入路径；其余静态文件维持原有预压缩逻辑。
      if (target === indexHtml) {
        serveIndexHtml(ctx);
        return;
      }
      const precompressed = pickPrecompressed(ctx, target);
      serveFile(ctx, precompressed?.file ?? target, {
        cacheControl: cacheControlFor(dist, target),
        typeFrom: target,
        encoding: precompressed?.encoding,
      });
      return;
    }

    // 带扩展名却不存在的是缺失资源，不能回退成 HTML（否则会以 200 返回页面内容）。
    if (extname(relative)) {
      reply(ctx, 404, { error: 'Not Found' });
      return;
    }

    serveIndexHtml(ctx);
  };
}
