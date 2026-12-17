/** 场景运行时的小工具：失败类型、看门狗、登录态与截图落盘。 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ATTACH_DIR } from '../../../db.js';
import * as automationRepo from '../repositories/scenarios.js';
import { decryptVariables, encryptVariables, type JsonRecord } from './automationShared.js';
export class ScenarioFailure extends Error {}

// —————————————————————————————— 看门狗与浏览器 ——————————————————————————————

/** 场景级看门狗：脚本内死循环或不可中断等待不能拖死整个运行队列。 */
export function withWatchdog<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScenarioFailure(`${label}超过 ${Math.round(ms / 1000)} 秒未完成，已强制中止`)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

export function watchdogMs(timeoutMs: number): number {
  return Math.max(120_000, timeoutMs * 2);
}

/** 项目默认登录态（storageState）：存在则注入 newContext，实现「登录一次、全部场景复用」。 */
export async function loadProjectStorageState(projectId: number | null | undefined): Promise<JsonRecord | undefined> {
  if (!projectId) return undefined;
  const settings = await automationRepo.findProjectAutomationSettings(projectId);
  const name = String(settings?.session_name || '').trim();
  if (!name) return undefined;
  const row = await automationRepo.findAutomationSessionStorageState(projectId, name);
  if (!row?.storage_state) return undefined;
  const state = decryptVariables(row.storage_state);
  return state && Object.keys(state).length ? state as JsonRecord : undefined;
}

/** 注入脚本的登录态 API：脚本内 await session.save('名称') 即可把当前 storageState 存为项目级登录态资产。 */
export function redactUrlQuery(text: string): string {
  return String(text || '').replace(/([?&][^=?&#\s]+)=([^&#\s]*)/g, '$1=***');
}

export async function saveScreenshotArtifacts(page: import('playwright').Page, artifacts: JsonRecord[]): Promise<void> {
  if (!existsSync(ATTACH_DIR)) mkdirSync(ATTACH_DIR, { recursive: true });
  const name = `automation_${Date.now()}_${randomUUID().slice(0, 8)}.png`;
  // 必须等待写盘完成：运行可能在截图落盘前结束并关闭 context，导致附件登记了但文件缺失
  await page.screenshot({ path: join(ATTACH_DIR, name), fullPage: true });
  artifacts.push({ stored_name: name, name, kind: 'screenshot', mime: 'image/png' });
}

/** 条件判定：left/right 支持 {{var}} 插值；操作符语义与 assertValue 六种一致（单一来源）。 */

export function buildSessionApi(projectId: number | null | undefined, context: import('playwright').BrowserContext) {
  return {
    save: async (name: unknown) => {
      const sessionName = String(name || 'default').trim() || 'default';
      const state = await context.storageState() as unknown as JsonRecord;
      const origins = Array.isArray((state as { origins?: unknown[] }).origins) ? (state as { origins: unknown[] }).origins.length : 0;
      await automationRepo.upsertAutomationSession({
        projectId: projectId ?? null,
        name: sessionName,
        storageState: encryptVariables(state),
        originsCount: origins,
      });
      return sessionName;
    },
  };
}

/** 从共享 holder 取（或惰性启动）运行级浏览器：一次运行至多一个 Chromium，场景间复用。 */
export async function acquireBrowser(holder: { browser: import('playwright').Browser | null }): Promise<import('playwright').Browser> {
  if (!holder.browser) {
    const { chromium } = await import('playwright');
    holder.browser = await chromium.launch({ headless: true });
  }
  return holder.browser;
}

