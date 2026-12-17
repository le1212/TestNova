import { defineConfig, type Plugin } from 'vite';
import type { OutputChunk } from 'rollup';
import react from '@vitejs/plugin-react';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

/** 预压缩的目标格式：只有文本类资源值得压缩，图片/字体压缩后反而更大。 */
const PRECOMPRESSIBLE = new Set(['.js', '.css', '.html', '.svg']);
/** 小于该体积的文件压缩收益低于请求开销。 */
const MIN_BYTES = 1024;

/**
 * 构建期生成 .br / .gz 兄弟文件，由服务端（server/src/web.ts）按 Accept-Encoding 直接发送。
 * 静态资源带哈希可永久缓存，所以压缩只需在构建时做一次，运行时零成本。
 */
function precompress(): Plugin {
  // 跟随 vite 解析后的真实输出目录：命令行覆盖 --outDir 时不能误压仓库里的 dist。
  let outDir = 'dist';
  return {
    name: 'tcm-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else files.push(full);
        }
      };
      walk(outDir);

      let savedBytes = 0;
      for (const file of files) {
        if (!PRECOMPRESSIBLE.has(extname(file).toLowerCase())) continue;
        if (statSync(file).size < MIN_BYTES) continue;
        const raw = readFileSync(file);
        const brotli = brotliCompressSync(raw, {
          params: {
            // q11 是最高档，197 个产物文件实测压缩耗时约 38s；q10 体积仅差 1-2% 但速度约一倍。
            // 压缩只在构建期做一次（静态资源按内容哈希永久缓存），优先构建速度。
            [constants.BROTLI_PARAM_QUALITY]: 10,
            [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
          },
        });
        writeFileSync(`${file}.br`, brotli);
        writeFileSync(`${file}.gz`, gzipSync(raw, { level: 9 }));
        savedBytes += raw.length - brotli.length;
      }
      console.log(`[precompress] 已生成 .br/.gz，brotli 相比原始体积共减少 ${Math.round(savedBytes / 1024)}KB`);
    },
  };
}

/** 路由条目：component 指向 lazy 导入组件；redirect 用于根路径的 index 重定向。 */
interface RouteItem {
  path: string;
  component?: string;
  redirect?: string;
}

/**
 * 构建期生成「路由 → chunk」预加载清单（dist/route-preload.json）。
 *
 * 服务端（server/src/web.ts）按当前路径把对应页面分包注入成 <link rel="modulepreload">，
 * 页面代码与入口脚本并行下载，消掉「入口解析完才发现要再取一跳页面 chunk」的串行瀑布。
 * 路由表来自对 src/App.tsx 的静态解析：该文件的 lazy 导入与 <Route> 叶子格式稳定，
 * 解析不到时输出警告并降级（少注入或整份不注入），不会让构建失败。
 */
function routePreload(): Plugin {
  let routeItems: RouteItem[] = [];
  let lazyByComponent = new Map<string, string>();
  let webRoot = '';

  const parseAppRoutes = (root: string): void => {
    const source = readFileSync(join(root, 'src', 'App.tsx'), 'utf8');
    // const X = lazy(() => import('./pages/X'))
    lazyByComponent = new Map();
    for (const match of source.matchAll(/const\s+(\w+)\s*=\s*lazy\(\s*\(\)\s*=>\s*import\(\s*['"]([^'"]+)['"]\s*\)\s*\)/g)) {
      lazyByComponent.set(match[1], match[2]);
    }
    const items: RouteItem[] = [];
    // <Route path="x" element={<X />} />（布局包裹的多行 Route 因元素非自闭合不会被误捕）
    for (const match of source.matchAll(/<Route\s+path="([^"]+)"\s+element=\{\s*<(\w+)\s*\/>\s*\}\s*\/>/g)) {
      // 布局内子路由是相对路径，顶层路由自带 "/"，与 React Router 的拼接规则一致。
      items.push({ path: match[1].startsWith('/') ? match[1] : `/${match[1]}`, component: match[2] });
    }
    // <Route index element={<Navigate to="/projects" replace />} />：根路径先跳转到目标路由
    for (const match of source.matchAll(/<Route\s+index\s+element=\{\s*<Navigate\s+to="([^"]+)"[^>]*\/>\s*\}\s*\/>/g)) {
      items.push({ path: '/', redirect: match[1] });
    }
    if (items.length < 5) console.warn(`[route-preload] App.tsx 只解析出 ${items.length} 条路由，格式可能已变化，清单将不完整`);
    for (const item of items) {
      if (item.component && !lazyByComponent.has(item.component)) {
        console.warn(`[route-preload] 路由 ${item.path} 的组件 ${item.component} 缺少 lazy 导入，跳过`);
      }
    }
    routeItems = items.filter((item) => !item.component || lazyByComponent.has(item.component));
  };

  return {
    name: 'tcm-route-preload',
    apply: 'build',
    configResolved(config) {
      // generateBundle 钩子里拿不到 config 参数，这里存下解析后的 web 根目录。
      webRoot = config.root;
      parseAppRoutes(config.root);
    },
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((output): output is OutputChunk => output.type === 'chunk');
      const entryChunk = chunks.find((chunk) => chunk.isEntry);
      if (!entryChunk) return;

      // 从 start 开始收集静态 import 闭包（动态 import 不追：那是按需加载的下一跳）。
      const collectClosure = (start: OutputChunk) => {
        const files = new Set<string>();
        const css = new Set<string>();
        const walk = (file: string) => {
          if (files.has(file)) return;
          files.add(file);
          const chunk = bundle[file];
          if (!chunk || chunk.type !== 'chunk') return;
          for (const item of chunk.viteMetadata?.importedCss ?? []) css.add(item);
          for (const dep of chunk.imports) walk(dep);
        };
        walk(start.fileName);
        return { files, css };
      };
      const entryClosure = collectClosure(entryChunk);

      const posix = (value: string) => value.split(sep).join('/');
      const moduleKey = (absolutePath: string) => posix(relative(webRoot, absolutePath)).replace(/\.[jt]sx?$/, '');
      // 源码模块 → 动态入口 chunk；同时登记去掉 /index 后缀的别名，兼容 `./pages/cases` 与目录写法。
      const chunkByModule = new Map<string, OutputChunk>();
      for (const chunk of chunks) {
        if (!chunk.isDynamicEntry || !chunk.facadeModuleId) continue;
        const key = moduleKey(chunk.facadeModuleId);
        chunkByModule.set(key, chunk);
        const alias = key.replace(/\/index$/, '');
        if (alias !== key) chunkByModule.set(alias, chunk);
      }

      const resolved = new Map<string, { js: string[]; css: string[] }>();
      for (const item of routeItems) {
        if (!item.component) continue;
        const specifier = lazyByComponent.get(item.component);
        if (!specifier) continue;
        const chunk = chunkByModule.get(moduleKey(resolve(webRoot, 'src', specifier)));
        if (!chunk) {
          console.warn(`[route-preload] 产物中未找到 ${item.component}（${specifier}）对应 chunk，该路由不注入预载`);
          continue;
        }
        const closure = collectClosure(chunk);
        // 入口闭包已覆盖的依赖不重复注入；页面 chunk 自身排第一（它是加载主目标）。
        resolved.set(item.path, {
          js: [chunk.fileName, ...[...closure.files].filter((file) => file !== chunk.fileName && !entryClosure.files.has(file))],
          css: [...closure.css].filter((file) => !entryClosure.css.has(file)),
        });
      }

      const routeMap: Record<string, { js: string[]; css: string[] }> = {};
      for (const item of routeItems) {
        const preload = item.redirect ? resolved.get(item.redirect) : resolved.get(item.path);
        if (preload) routeMap[item.path] = preload;
      }
      this.emitFile({ type: 'asset', fileName: 'route-preload.json', source: JSON.stringify({ routes: routeMap }) });
      console.log(`[route-preload] 已生成 ${Object.keys(routeMap).length} 条路由的预加载清单`);
    },
  };
}

export default defineConfig({
  appType: 'spa',
  plugins: [react(), routePreload(), precompress()],
  server: {
    host: true, // 监听所有网卡，允许局域网访问
    port: 5173,
    proxy: {
      '^/api(?:/|$)': {
        target: process.env.TCM_API_PROXY || 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    // 目标语法放宽到 es2020：现代浏览器原生支持可选链/空值合并等，减少转译与体积
    target: 'es2020',
    // 1000KB：保持对超大 chunk 的告警能力（曾调到 1500 掩盖了 antd 全量打包问题）
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          // antd 不再整体打成一个大 vendor：全部路由用到的组件合在一起有 1.37MB，
          // 每条路由启动都要解析全集。交给 rollup 自然分包——单页独有的组件跟随页面
          // chunk，跨页共享的组件自动聚成共享 chunk，按路由只加载真正用到的那部分。
          // 图标库单独拆：图标改动独立失效，不必连带重下其它共享 chunk。
          'antd-icons': ['@ant-design/icons'],
        },
      },
    },
  },
});
