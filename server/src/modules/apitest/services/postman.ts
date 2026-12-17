/** Postman 集合/环境解析与导入（纯解析 + 批量落库编排）。 */
import { now } from '../../../db.js';
import { encryptVariables } from '../../automation/public.js';
import { upsertEnvironment } from '../../automation/index.js';
import {
  findActiveApiDefinitionIdByMethodPath,
  findApiCaseIdByName,
  insertPostmanApiCase,
  listApiCaseNames,
  updatePostmanApiCase,
} from '../repositories/cases.js';

type AssertionDraft = { kind: 'status' | 'body' | 'body_text' | 'header'; path?: string; operator: string; value?: string };
type PostmanEntry = { key?: string; value?: string; disabled?: boolean; type?: string; src?: string | string[] };

interface NewApiCase {
  name: string;
  method: string;
  url: string;
  folder: string;
  headers: Array<{ key: string; value: string; enabled?: boolean }>;
  body: string;
  body_type: string;
  assertions: AssertionDraft[];
  scripts: string;
  description: string;
}

/** Postman 的脚本挂在 item 级（v2.1 标准）或 request 级（旧版兼容），两处都要读。 */
export function postmanScripts(node: any): { test: string; prerequest: string } {
  const events: any[] = [
    ...(Array.isArray(node?.event) ? node.event : []),
    ...(Array.isArray(node?.request?.event) ? node.request.event : []),
  ];
  const read = (listen: string) => {
    const hit = events.find((e) => e?.listen === listen);
    const exec = hit?.script?.exec;
    if (Array.isArray(exec)) return exec.join('\n');
    return typeof exec === 'string' ? exec : '';
  };
  return { test: read('test'), prerequest: read('prerequest') };
}

/** 解析 JS 字面量：字符串/数字/布尔/null，其余视为不可转换。 */
function parseJsLiteral(raw: string): { ok: boolean; value?: string } {
  const text = raw.trim();
  const str = text.match(/^['"]([\s\S]*)['"]$/);
  if (str) return { ok: true, value: str[1] };
  if (/^-?\d+(\.\d+)?$/.test(text)) return { ok: true, value: text };
  if (text === 'true' || text === 'false') return { ok: true, value: text };
  return { ok: false };
}

/** 断言链名 → 系统 operator（类型校验类降级为「存在」，与系统能力对齐）。 */
function parseChain(chain: string): { operator: string; value?: string; property?: string } | 'skip' {
  const eql = chain.match(/\.to\.(?:deep\.)?(?:eql|equal|equals)\s*\(\s*([^)]*)\)/);
  if (eql) {
    const literal = parseJsLiteral(eql[1]);
    return literal.ok ? { operator: 'equals', value: literal.value } : 'skip';
  }
  const include = chain.match(/\.to\.(?:include|contain|contains)\s*\(\s*([^)]*)\)/);
  if (include) {
    const literal = parseJsLiteral(include[1]);
    return literal.ok ? { operator: 'contains', value: literal.value } : 'skip';
  }
  const above = chain.match(/\.to\.be\.above\s*\(\s*(-?\d+(?:\.\d+)?)\s*\)/);
  if (above) return { operator: 'gt', value: above[1] };
  const below = chain.match(/\.to\.be\.below\s*\(\s*(-?\d+(?:\.\d+)?)\s*\)/);
  if (below) return { operator: 'lt', value: below[1] };
  if (/\.to\.be\.true\b/.test(chain)) return { operator: 'equals', value: 'true' };
  if (/\.to\.be\.false\b/.test(chain)) return { operator: 'equals', value: 'false' };
  const property = chain.match(/\.to\.have\.property\s*\(\s*['"]([^'"]+)['"]\s*\)/);
  if (property) return { operator: 'exists', property: property[1] };
  // 类型/非空断言（to.be.a('string').and.not.empty / to.not.be.null）→ 存在性
  if (/\.to\.be\.an?\s*\(/.test(chain) || /\.to\.not\.be\.(?:null|undefined)\b/.test(chain) || /\.not\.empty\b/.test(chain)) {
    return { operator: 'exists' };
  }
  return 'skip';
}

/** 取 pm.expect( 的第一个实参：跳过括号、数组与字符串内部的逗号，
    否则 valueAt(body, 'a.b') 或 pm.expect(x, 'message') 会被错误截断。 */
function firstArgument(raw: string): string {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === String.fromCharCode(92)) { i += 1; continue; } // 转义符：跳过被转义的引号
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) return raw.slice(0, i);
  }
  return raw;
}

/** 断言主体 → 目标（响应体路径 / 响应头 / 响应文本）。 */
function parseSubject(raw: string, aliases: Map<string, { kind: 'header' | 'body'; path: string }>): { kind: AssertionDraft['kind']; path: string } | null {
  const subject = firstArgument(raw).trim();
  if (subject === 'body' || subject === 'pm.response.json()') return { kind: 'body', path: '' };
  if (subject === 'pm.response.text()') return { kind: 'body_text', path: '' };
  let m = subject.match(/^(?:body|pm\.response\.json\(\))\.([\w.$]+)$/);
  if (m) return { kind: 'body', path: m[1].replace(/\.\.+/g, '.') };
  m = subject.match(/^valueAt\(\s*(?:body|pm\.response\.json\(\))\s*,\s*['"]([^'"]+)['"]\s*\)$/);
  if (m) return { kind: 'body', path: m[1].replace(/^\.+|\.+$/g, '') };
  const alias = aliases.get(subject);
  if (alias) return { kind: alias.kind, path: alias.path };
  m = subject.match(/^([A-Za-z_$][\w$]*)\.([\w.$]+)$/);
  if (m) {
    const parent = aliases.get(m[1]);
    if (parent?.kind === 'body') return { kind: 'body', path: `${parent.path ? `${parent.path}.` : ''}${m[2]}` };
  }
  return null;
}

/** 把 Postman 测试脚本的常用断言转成系统断言行；无法解析的语句计入 skipped。 */
export function parsePostmanTestScript(code: string): { assertions: AssertionDraft[]; skipped: number } {
  const source = String(code || '');
  const aliases = new Map<string, { kind: 'header' | 'body'; path: string }>();
  for (const m of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*pm\.response\.headers\.get\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    aliases.set(m[1], { kind: 'header', path: m[2] });
  }
  for (const m of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*pm\.response\.json\(\)/g)) {
    aliases.set(m[1], { kind: 'body', path: '' });
  }
  for (const m of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:body|pm\.response\.json\(\))\.([\w.$]+)/g)) {
    aliases.set(m[1], { kind: 'body', path: m[2] });
  }

  const assertions: AssertionDraft[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  /** 只保留真正有值的字段，避免产出 value: undefined 这类脏对象。 */
  const build = (kind: AssertionDraft['kind'], operator: string, path?: string, value?: string): AssertionDraft => {
    const draft: AssertionDraft = { kind, operator };
    if (path) draft.path = path;
    if (value !== undefined) draft.value = value;
    return draft;
  };
  const push = (draft: AssertionDraft) => {
    const key = `${draft.kind}|${draft.path || ''}|${draft.operator}|${draft.value ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    assertions.push(draft);
  };

  // 状态码：pm.response.to.have.status(200) / pm.expect(pm.response.code).to.eql(200)
  for (const m of source.matchAll(/to\.have\.status\s*\(\s*(\d{3})\s*\)/g)) {
    push(build('status', 'equals', undefined, m[1]));
  }
  for (const m of source.matchAll(/pm\.response\.code\s*\)?\s*\.to\.(?:eql|equal)\s*\(\s*(\d{3})\s*\)/g)) {
    push(build('status', 'equals', undefined, m[1]));
  }

  // pm.expect(<subject>[, message]).<chain>
  const marker = 'pm.expect(';
  let index = source.indexOf(marker);
  while (index >= 0) {
    let depth = 0;
    let end = -1;
    for (let i = index + marker.length - 1; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end < 0) break;
    const subjectRaw = source.slice(index + marker.length, end);
    const chainEnd = (() => {
      const stop = source.slice(end + 1).search(/;|\n/);
      return stop < 0 ? source.length : end + 1 + stop;
    })();
    const chain = source.slice(end + 1, chainEnd);
    const parsed = chain.includes('.to.') ? parseChain(chain) : 'skip';
    const subject = parsed === 'skip' ? null : parseSubject(subjectRaw, aliases);
    if (parsed === 'skip' || !subject) {
      skipped += 1;
    } else if (parsed.property) {
      push(build(subject.kind, parsed.operator, subject.path ? `${subject.path}.${parsed.property}` : parsed.property));
    } else {
      push(build(subject.kind, parsed.operator, subject.path, parsed.value));
    }
    index = source.indexOf(marker, end + 1);
  }
  // 条件分支（if 分支 / oneOf 多选一）会产出同一目标的不同期望值，而系统断言是无条件等值比较，
  // 保留任一条都会让用例必然失败——整组丢弃并计入未转换，交给「脚本」页签人工确认。
  const equalsByTarget = new Map<string, Set<string>>();
  for (const a of assertions) {
    if (a.operator !== 'equals') continue;
    const key = `${a.kind}|${a.path || ''}`;
    const values = equalsByTarget.get(key) || new Set<string>();
    values.add(String(a.value ?? ''));
    equalsByTarget.set(key, values);
  }
  const conflicting = new Set<string>();
  for (const [key, values] of equalsByTarget) {
    if (values.size > 1) conflicting.add(key);
  }
  const finalAssertions = assertions.filter((a) => !(a.operator === 'equals' && conflicting.has(`${a.kind}|${a.path || ''}`)));
  skipped += assertions.length - finalAssertions.length;

  return { assertions: finalAssertions.slice(0, 20), skipped };
}

/** 集合导出的判定：v2.x 都带 info + item 树。 */
export function isPostmanCollection(data: unknown): boolean {
  return !!data && typeof data === 'object' && Array.isArray((data as any).item) && !!(data as any).info;
}

/** 环境导出的判定：name + values 数组。 */
export function isPostmanEnvironment(data: unknown): boolean {
  return !!data && typeof data === 'object' && typeof (data as any).name === 'string' && Array.isArray((data as any).values);
}

/** 请求地址取 raw 优先（保住 {{变量}}），老版本结构再按 host/path/query 重建。 */
export function postmanUrlRaw(url: unknown): string {
  if (typeof url === 'string') return url.trim();
  if (!url || typeof url !== 'object') return '';
  const u = url as { raw?: string; protocol?: string; host?: unknown; path?: unknown; query?: PostmanEntry[] };
  if (typeof u.raw === 'string' && u.raw.trim()) return u.raw.trim();
  const host = Array.isArray(u.host) ? u.host.join('.') : String(u.host ?? '');
  const path = Array.isArray(u.path) ? u.path.join('/') : String(u.path ?? '');
  if (!host) return '';
  const base = `${u.protocol ? `${u.protocol}:` : 'https:'}//${host}${path ? `/${path}` : ''}`;
  const query = (Array.isArray(u.query) ? u.query : [])
    .filter((q) => q?.key)
    .map((q) => (q.value ? `${q.key}=${q.value}` : String(q.key)))
    .join('&');
  return query ? `${base}?${query}` : base;
}

function postmanDescription(desc: unknown): string {
  if (typeof desc === 'string') return desc.slice(0, 500);
  if (desc && typeof desc === 'object' && typeof (desc as any).content === 'string') return (desc as any).content.slice(0, 500);
  return '';
}

/** Postman body 按模式映射到本系统 body_type：raw(json/text/xml/html)、urlencoded→form、formdata→multipart（文件只记名，内容需重选）、graphql→json。 */
export function parsePostmanRequestBody(request: any): { body: string; body_type: string } {
  const b = request?.body;
  if (!b || !b.mode) return { body: '', body_type: 'none' };
  if (b.mode === 'raw') {
    const raw = String(b.raw ?? '');
    const lang = String(b.options?.raw?.language || '').toLowerCase();
    let looksJson = false;
    try { JSON.parse(raw); looksJson = true; } catch { /* 非 JSON 内容按声明或文本处理 */ }
    const type = lang === 'json' || (!lang && looksJson) ? 'json' : lang === 'xml' || lang === 'html' ? lang : 'text';
    return { body: raw, body_type: type };
  }
  if (b.mode === 'urlencoded') {
    const rows = (Array.isArray(b.urlencoded) ? b.urlencoded : [])
      .filter((e: PostmanEntry) => e?.key)
      .map((e: PostmanEntry) => ({ key: String(e.key), value: String(e.value ?? ''), enabled: e.disabled !== true }));
    return { body: JSON.stringify(rows), body_type: 'form' };
  }
  if (b.mode === 'formdata') {
    const rows = (Array.isArray(b.formdata) ? b.formdata : []).map((e: PostmanEntry) => {
      const isFile = String(e?.type || 'text') === 'file';
      const src = Array.isArray(e?.src) ? e.src[0] : e?.src;
      return {
        key: String(e?.key ?? ''),
        value: isFile ? '' : String(e?.value ?? ''),
        enabled: e?.disabled !== true,
        type: isFile ? 'file' : 'text',
        file_name: isFile && src ? String(src) : undefined,
      };
    });
    return { body: JSON.stringify(rows), body_type: 'multipart' };
  }
  if (b.mode === 'graphql' && b.graphql) return { body: JSON.stringify(b.graphql), body_type: 'json' };
  return { body: '', body_type: 'none' };
}

/** 深度优先展开 item 树为用例草稿，目录层级记入 folder；测试/预请求脚本无法自动转换，在描述中标注。 */
export function collectPostmanRequests(items: unknown, out: NewApiCase[] = [], folder = ''): NewApiCase[] {
  for (const raw of Array.isArray(items) ? items : []) {
    const node = raw as any;
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.item)) {
      const childFolder = node.name ? (folder ? `${folder}/${node.name}` : String(node.name)) : folder;
      collectPostmanRequests(node.item, out, childFolder);
      continue;
    }
    if (!node.request) continue;
    const request = typeof node.request === 'string' ? { url: node.request } : node.request;
    const { test, prerequest } = postmanScripts(node);
    const converted = parsePostmanTestScript(test);
    const notes: string[] = [];
    if (test.trim()) {
      notes.push(converted.assertions.length
        ? `Postman 测试脚本已转换 ${converted.assertions.length} 条断言${converted.skipped ? `，另有 ${converted.skipped} 条未转换` : ''}`
        : '含 Postman 测试脚本，未能自动转换断言');
    }
    if (prerequest.trim()) notes.push('含预请求脚本（如签名/加密），不会在服务端执行');
    const { body, body_type } = parsePostmanRequestBody(request);
    out.push({
      name: String(node.name || postmanUrlRaw(request.url) || '未命名请求').slice(0, 100),
      method: String(request.method || 'GET').toUpperCase(),
      url: postmanUrlRaw(request.url),
      folder,
      headers: (Array.isArray(request.header) ? request.header : [])
        .filter((h: any) => h?.key)
        .map((h: any) => ({ key: String(h.key), value: String(h.value ?? ''), enabled: h.disabled !== true })),
      body,
      body_type,
      assertions: converted.assertions,
      scripts: JSON.stringify({ test, prerequest }),
      description: [postmanDescription(request.description), ...notes].filter(Boolean).join('；'),
    });
  }
  return out;
}

/** 环境导出 → 运行环境：取常用键作基础地址（保留在变量里，{{baseUrl}} 仍可插值）。 */
export function parsePostmanEnvironment(data: any): { name: string; base_url: string; variables: Record<string, string> } {
  const variables: Record<string, string> = {};
  for (const v of Array.isArray(data.values) ? data.values : []) {
    if (!v?.key || v.enabled === false) continue;
    variables[String(v.key)] = String(v.value ?? '');
  }
  let base_url = '';
  for (const k of ['base_url', 'baseUrl', 'BASE_URL', 'baseurl', 'host', 'apiUrl', 'url']) {
    if (variables[k]) {
      base_url = variables[k].replace(/\/+$/, '');
      break;
    }
  }
  return { name: String(data.name || '导入环境').slice(0, 100), base_url, variables };
}

/** 批量导入 Postman 集合/环境导出 JSON：环境按名称 upsert；集合请求展开为用例。
 *  重名默认加序号新建；overwrite 时改为覆盖更新同名用例（用于重新导入以补齐文件夹结构）。 */
export async function importPostmanFiles(
  projectId: number,
  allFiles: any[],
  overwrite: boolean,
): Promise<{ environments: number; cases: number; updated: number; assertions: number; skipped: Array<{ name: string; reason: string }> }> {
  let envCount = 0;
  let caseCount = 0;
  let updatedCount = 0;
  let assertionCount = 0;
  const skipped: Array<{ name: string; reason: string }> = [];
  if (allFiles.length > 20) skipped.push({ name: `另有 ${allFiles.length - 20} 个文件`, reason: '单次最多导入 20 个文件' });
  const files = allFiles.slice(0, 20);
  const existingNames = new Set<string>(await listApiCaseNames(projectId));
  for (const file of files) {
    const fileName = String(file?.name || '未命名文件');
    const content = String(file?.content || '');
    if (content.length > 2 * 1024 * 1024) {
      skipped.push({ name: fileName, reason: '文件超过 2MB' });
      continue;
    }
    let data: any;
    try {
      data = JSON.parse(content);
    } catch {
      skipped.push({ name: fileName, reason: '不是合法 JSON' });
      continue;
    }
    if (isPostmanEnvironment(data)) {
      const env = parsePostmanEnvironment(data);
      await upsertEnvironment({
        projectId,
        name: env.name,
        baseUrl: env.base_url,
        variables: encryptVariables(env.variables),
        updatedAt: now(),
      });
      envCount += 1;
      continue;
    }
    if (!isPostmanCollection(data)) {
      skipped.push({ name: fileName, reason: '未识别为 Postman 集合或环境导出' });
      continue;
    }
    for (const r of collectPostmanRequests(data.item).slice(0, 2000)) {
      assertionCount += r.assertions.length;
      // 定义归属（一期）：同 project + method + 路径一致的定义自动挂接（URL 先剥查询串再比对）。
      const definitionId = await findDefinitionByMethodUrl(projectId, r.method, r.url);
      if (overwrite) {
        const existingId = await findApiCaseIdByName(projectId, r.name);
        if (existingId) {
          await updatePostmanApiCase(existingId, {
            method: r.method,
            url: r.url,
            headers: JSON.stringify(r.headers),
            body: r.body,
            bodyType: r.body_type,
            assertions: JSON.stringify(r.assertions),
            scripts: r.scripts,
            description: r.description,
            folder: r.folder,
            definitionId,
            updatedAt: now(),
          });
          updatedCount += 1;
          continue;
        }
      }
      let name = r.name;
      let n = 2;
      while (existingNames.has(name)) {
        name = `${r.name} (${n})`;
        n += 1;
      }
      existingNames.add(name);
      await insertPostmanApiCase({
        projectId,
        name,
        method: r.method,
        url: r.url,
        headers: JSON.stringify(r.headers),
        body: r.body,
        bodyType: r.body_type,
        assertions: JSON.stringify(r.assertions),
        scripts: r.scripts,
        description: r.description,
        folder: r.folder,
        definitionId,
      });
      caseCount += 1;
    }
  }
  return { environments: envCount, cases: caseCount, updated: updatedCount, assertions: assertionCount, skipped };
}

/** 定义归属：URL 剥查询串与锚点后按 method+path 精确匹配既有定义（定义库一期归属钩子）。 */
async function findDefinitionByMethodUrl(projectId: number, method: string, url: string): Promise<number | null> {
  const basePath = String(url || '').split(/[?#]/)[0].trim();
  const match = /\/([^/?#]*)/.exec(basePath);
  if (!match) return null;
  return findActiveApiDefinitionIdByMethodPath(projectId, method, match[1] || '/');
}
