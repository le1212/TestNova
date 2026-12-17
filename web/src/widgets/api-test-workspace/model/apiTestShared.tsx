/** 接口测试工作台：类型、常量与小部件。 */
import { useEffect, useRef, useState } from 'react';
import { Tag, Tooltip } from 'antd';
import { METHODS, METHOD_COLOR, buildFolderTree } from '../../../entities/api-test';

export interface HeaderItem {
  key: string;
  value: string;
  enabled?: boolean;
}

export interface ParamItem {
  key: string;
  value: string;
  enabled?: boolean;
}

export interface KVPair {
  key: string;
  value: string;
  enabled?: boolean;
}

export interface MultipartField extends KVPair {
  type?: 'text' | 'file';
  file_name?: string;
}

export interface AssertionItem {
  kind: 'status' | 'body' | 'body_text' | 'header';
  path?: string;
  operator?: string;
  value?: string;
  enabled?: boolean;
}

export interface AssertionDetail {
  path: string;
  operator: string;
  value: unknown;
  actual: unknown;
  passed: boolean;
  message: string;
}

export interface ApiCase {
  id: number;
  project_id: number;
  name: string;
  method: string;
  url: string;
  folder: string;
  headers: HeaderItem[];
  body: string;
  body_type: string;
  assertions: AssertionItem[];
  scripts: string;
  description: string;
  updated_at?: string;
}

export interface ScriptTestResult {
  name: string;
  passed: boolean;
  error?: string;
}

export interface SendResponse {
  ok: boolean;
  result?: 'passed' | 'failed' | 'error';
  assertions?: AssertionDetail[];
  script_tests?: ScriptTestResult[];
  script_log?: string[];
  env_writes?: string[];
  status: number;
  status_text: string;
  duration_ms: number;
  size: number;
  truncated: boolean;
  headers: { key: string; value: string }[];
  body_text: string;
  history_id: number | null;
}

export interface HistoryView {
  id: number;
  method: string;
  url: string;
  result?: string;
  assertionSummary: string;
  resp: SendResponse;
}

/** 一个请求标签页：已保存的用例（caseId）或草稿，各自持有响应与历史预览。 */
export interface WorkTab {
  key: string;
  caseId: number | null;
  name: string;
  description: string;
  folder: string;
  method: string;
  url: string;
  params: ParamItem[];
  headers: HeaderItem[];
  bodyType: string;
  body: string;
  assertions: AssertionItem[];
  scripts: string;
  sending: boolean;
  dirty: boolean;
  response: SendResponse | null;
  sendError: string;
  respTab: string;
  historyView: HistoryView | null;
}

export interface FolderNode {
  name: string;
  path: string;
  children: FolderNode[];
  items: ApiCase[];
}

export const RAW_FORMATS = ['json', 'text', 'xml', 'html'];
export const OPERATOR_OPTIONS = [
  { value: 'equals', label: '等于' },
  { value: 'not_equals', label: '不等于' },
  { value: 'contains', label: '包含' },
  { value: 'exists', label: '存在' },
  { value: 'gt', label: '大于' },
  { value: 'lt', label: '小于' },
];
export const METHOD_OPTIONS = METHODS.map((m) => ({ value: m, label: <b style={{ color: METHOD_COLOR[m] }}>{m}</b> }));

export function statusColor(status: number): string {
  if (status >= 200 && status < 300) return '#2e8b57';
  if (status >= 300 && status < 400) return '#2f4a7d';
  if (status >= 400 && status < 500) return '#d98e32';
  if (status >= 500) return '#c0392b';
  return '#8a8f98';
}

export function formatBytes(n: number): string {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export const emptyParam = (): ParamItem => ({ key: '', value: '', enabled: true });
export const emptyHeader = (): HeaderItem => ({ key: '', value: '', enabled: true });

/** 地址栏与参数表共用同一份原始文本：不做解码/编码，保住 {{变量}} 与手工转义不被破坏。 */
export function splitUrlParams(url: string): { base: string; params: ParamItem[] } {
  const qi = url.indexOf('?');
  if (qi < 0) return { base: url, params: [emptyParam()] };
  const rows = url.slice(qi + 1).split('&').filter(Boolean).map((chunk) => {
    const eq = chunk.indexOf('=');
    return eq < 0
      ? { key: chunk, value: '', enabled: true }
      : { key: chunk.slice(0, eq), value: chunk.slice(eq + 1), enabled: true };
  });
  return { base: url.slice(0, qi), params: rows.length ? [...rows, emptyParam()] : [emptyParam()] };
}

export function buildUrlFromParams(base: string, params: ParamItem[]): string {
  const query = params
    .filter((p) => p.enabled !== false && p.key.trim())
    .map((p) => (p.value === '' ? p.key : `${p.key}=${p.value}`))
    .join('&');
  return query ? `${base}?${query}` : base;
}

export function parsePairs(body: string): KVPair[] {
  try {
    const arr = JSON.parse(body || '[]');
    if (Array.isArray(arr)) return arr.map((p: any) => ({ key: String(p?.key ?? ''), value: String(p?.value ?? ''), enabled: p?.enabled !== false }));
  } catch { /* 草稿尚未格式化时视为空表 */ }
  return [{ key: '', value: '', enabled: true }];
}

export function parseFields(body: string): MultipartField[] {
  try {
    const arr = JSON.parse(body || '[]');
    if (Array.isArray(arr)) {
      return arr.map((f: any) => ({
        key: String(f?.key ?? ''),
        value: String(f?.value ?? ''),
        enabled: f?.enabled !== false,
        type: f?.type === 'file' ? 'file' : 'text',
        file_name: f?.file_name ? String(f.file_name) : undefined,
      }));
    }
  } catch { /* 同上 */ }
  return [{ key: '', value: '', enabled: true, type: 'text' }];
}

/** UI 请求体模式与存储格式互转：none / multipart / form(x-www-form-urlencoded) / raw(json|text|xml|html) */
export function bodyModeOf(bodyType: string): 'none' | 'multipart' | 'urlencoded' | 'raw' {
  if (bodyType === 'multipart') return 'multipart';
  if (bodyType === 'form') return 'urlencoded';
  if (RAW_FORMATS.includes(bodyType)) return 'raw';
  return 'none';
}

export function rawFormatOf(bodyType: string): string {
  return RAW_FORMATS.includes(bodyType) ? bodyType : 'json';
}

export function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** 左侧栏宽度约束与记忆键（px）。 */
export const SIDE_MIN = 220;
export const SIDE_MAX = 760;
export const SIDE_DEFAULT = 420;
export const SIDE_STORAGE_KEY = 'tcm_api_side_width';

export function sideMaxWidth(): number {
  return Math.max(SIDE_MIN, Math.min(SIDE_MAX, (typeof window === 'undefined' ? 1440 : window.innerWidth) - 480));
}

export function loadSideWidth(): number {
  const saved = Number(localStorage.getItem(SIDE_STORAGE_KEY));
  return saved >= SIDE_MIN && saved <= SIDE_MAX ? saved : SIDE_DEFAULT;
}

/** 仅在文本被实际截断时才弹出 Tooltip：短文本不打扰，长文本可读全名（hint 用于附上地址等次要信息）。 */
export function TruncatedText({ text, hint, className }: { text: string; hint?: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setTruncated(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);

  const span = <span ref={ref} className={className}>{text}</span>;
  if (!truncated) return span;
  return (
    <Tooltip
      title={hint ? (
        <div className="api-tip">
          <div className="api-tip-main">{text}</div>
          <div className="api-tip-hint">{hint}</div>
        </div>
      ) : text}
    >
      {span}
    </Tooltip>
  );
}

/** 集合树顺序：文件夹与请求都按名称做自然排序（00 < 01 < 02 < 02A < 03），与用例编号习惯一致。 */

export function resultBadge(result?: string) {
  if (result === 'passed') return <Tag color="green" style={{ marginRight: 0 }}>通过</Tag>;
  if (result === 'failed') return <Tag color="red" style={{ marginRight: 0 }}>失败</Tag>;
  if (result === 'error') return <Tag color="orange" style={{ marginRight: 0 }}>运行错误</Tag>;
  return null;
}

/** 解析用例保存的 Postman 原始脚本（JSON：{ test, prerequest }）。 */
export function parseStoredScripts(raw: string): { test: string; prerequest: string } {
  try {
    const parsed = JSON.parse(raw || '{}') as { test?: unknown; prerequest?: unknown };
    return { test: String(parsed?.test || ''), prerequest: String(parsed?.prerequest || '') };
  } catch {
    return { test: '', prerequest: '' };
  }
}

/** 脚本页签：只读展示导入的 Postman 原始脚本（断言已在导入时转换为「断言」页签条目）。 */
export function PostmanScriptsPanel({ raw }: { raw: string }) {
  const scripts = parseStoredScripts(raw);
  if (!scripts.test.trim() && !scripts.prerequest.trim()) {
    return <div className="api-kv-hint muted">该用例没有保存脚本。从 Postman 导入的用例会保留原始脚本（只读展示，不执行）。</div>;
  }
  return (
    <div className="api-scripts">
      <div className="api-scripts-note">
        导入时已把脚本中的断言自动转换为「断言」页签的条目；Postman JS 本身不在服务端执行，因此变量写入（pm.environment.set 等）与签名类预请求脚本仍需在 Postman 中运行。
      </div>
      {scripts.prerequest.trim() ? (
        <section className="api-scripts-block">
          <div className="api-scripts-head">预请求脚本 Pre-request</div>
          <pre className="api-scripts-code">{scripts.prerequest}</pre>
        </section>
      ) : null}
      {scripts.test.trim() ? (
        <section className="api-scripts-block">
          <div className="api-scripts-head">测试脚本 Tests</div>
          <pre className="api-scripts-code">{scripts.test}</pre>
        </section>
      ) : null}
    </div>
  );
}

/** 按 folder 路径构建集合树：排序、空目录注册等惯例收敛在共享 folderTree.ts，本文件只保留调用与视图语义。 */
export function buildTree(cases: ApiCase[], registryFolders: string[] = []): { folders: FolderNode[]; rootCases: ApiCase[] } {
  const { folders, rootItems } = buildFolderTree(
    cases,
    registryFolders,
    (item) => item.folder,
    (item) => item.name,
  ) as unknown as { folders: FolderNode[]; rootItems: ApiCase[] };
  return { folders, rootCases: rootItems };
}

/** 批量编辑文本（每行 key:value）与键值行互转。 */
export function pairsToBulk(rows: Array<{ key: string; value: string }>): string {
  return rows.filter((r) => r.key.trim()).map((r) => `${r.key}:${r.value}`).join('\n');
}

export function bulkToPairs(text: string): KVPair[] {
  const rows = text.split('\n').filter((line) => line.trim()).map((line) => {
    const index = line.indexOf(':');
    return index < 0
      ? { key: line.trim(), value: '', enabled: true }
      : { key: line.slice(0, index).trim(), value: line.slice(index + 1), enabled: true };
  });
  return rows.length ? rows : [{ key: '', value: '', enabled: true }];
}
