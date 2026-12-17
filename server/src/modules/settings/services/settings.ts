/**
 * 系统设置域应用服务：承接用户资料/密码、账号与角色、项目成员、系统设置 KV、
 * 审计日志、备份导出/恢复与开放 API 密钥等用例的校验、权限、审计与事务编排。
 * 数据访问全部下沉到 repositories/settings.ts（及既有域仓储），本文件不含 SQL；
 * 事务只通过 asyncDb.tx 开启，备份/摘要/模板/留存等能力复用既有服务，不重复实现。
 */
import type Database from 'better-sqlite3';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BACKUP_DIR, DATABASE_DRIVER, asyncDb, db } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { createBackup, formatBackupSize, listBackups as readBackupList } from './backup.js';
import { logAudit } from '../../platform/public.js';
import { backupTableNames, clearDerivedQueueTables, decodeBackupRow, streamJsonBackup } from './backupJson.js';
import { getAiUsageSummary as loadAiUsageSummary } from '../../ai/index.js';
import { deliverQualityDigest, getDigestSettings as loadDigestSettings, saveDigestSettings as persistDigestSettings } from './qualityDigest.js';

import {
  activateTemplate,
  deleteTemplate,
  getCaseGenerationTemplateConfig as readCaseGenerationTemplateConfig,
  saveTemplate,
} from '../../cases/public.js';
import {
  createApiKey as createOpenApiKey,
  listApiKeys as listOpenApiKeys,
  revokeApiKey as revokeOpenApiKey,
} from './openApi.js';
import {
  getNotificationRetentionDays,
  saveNotificationRetentionDays,
  getNotificationTemplates as readNotificationTemplates,
  saveNotificationTemplates as persistNotificationTemplates,
  validateTemplatesPayload,
} from '../../notifications/public.js';
import { clampAutoSyncHours, getAutoSyncHours, setAutoSyncHours } from '../../prototypes/index.js';
import { invalidateAllProjectIndexes, resetInterruptedVectorJobs, startProjectIndex } from '../../../ai/rag.js';
import { recoverInterruptedScenarioRuns } from '../../automation/index.js';
import { findProjectById } from '../../projects/index.js';
import * as repository from '../repositories/settings.js';
import { actorName, fail, type SettingsActor } from './settingsShared.js';
export type { SettingsActor } from './settingsShared.js';
export { changePassword, createRole, createUser, deleteUser, getProfile, listProjectMembers, listRoles, listUsers, removeProjectMember, resetUserPassword, setProjectMemberRoles, setUserStatus, updateProfile, updateRole } from './settingsAccounts.js';
/* ---------- AI 配置 ---------- */

const AI_SETTING_KEYS = [
  'ai.api_key',
  'ai.embedding_api_key',
  'ai.base_url',
  'ai.model',
  'ai.embedding_model',
  'ai.embedding_base_url',
  'ai.temperature',
  'ai.allow_shell',
  'ai.vision_enabled',
  'decision.min_confidence',
  'ai.interactive_concurrency',
  'ai.batch_concurrency',
  'ai.rpm_limit',
  'ai.tpm_limit',
] as const;

/** 数值型设置读取：历史配置可能为空或脏值，不能让设置页显示 NaN。 */
function numericSetting(value: string | null | undefined, fallback: number): number {
  if (value == null || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
export async function getAiSettings(): Promise<Record<string, unknown>> {
  const values = await repository.findSettingValues(AI_SETTING_KEYS);
  const get = (key: string): string | null => values.get(key) ?? null;
  const configuredKey = get('ai.api_key') || '';
  const embeddingKey = get('ai.embedding_api_key') || '';
  return {
    base_url: get('ai.base_url') || '',
    api_key_configured: Boolean(configuredKey),
    api_key_hint: configuredKey ? `${configuredKey.slice(0, 4)}...${configuredKey.slice(-4)}` : '',
    model: get('ai.model') || '',
    embedding_model: get('ai.embedding_model') ?? 'text-embedding-3-small',
    embedding_base_url: get('ai.embedding_base_url') || '',
    embedding_api_key_configured: Boolean(embeddingKey),
    embedding_api_key_hint: embeddingKey ? `${embeddingKey.slice(0, 4)}...${embeddingKey.slice(-4)}` : '',
    temperature: Number(get('ai.temperature') || 0.3),
    allow_shell: get('ai.allow_shell') === '1',
    vision_enabled: get('ai.vision_enabled') !== '0',
    decision_min_confidence: Number(get('decision.min_confidence') || 0.6),
    interactive_concurrency: numericSetting(get('ai.interactive_concurrency'), 4),
    batch_concurrency: numericSetting(get('ai.batch_concurrency'), 3),
    rpm_limit: numericSetting(get('ai.rpm_limit'), 0),
    tpm_limit: numericSetting(get('ai.tpm_limit'), 0),
  };
}

export async function saveAiSettings(body: Record<string, unknown> | undefined): Promise<{ ok: true }> {
  const b = (body || {}) as Record<string, unknown>;
  if (b.api_key !== undefined) await repository.upsertSettingValue('ai.api_key', String(b.api_key).trim());
  if (b.base_url !== undefined) await repository.upsertSettingValue('ai.base_url', String(b.base_url).trim().replace(/\/+$/, ''));
  if (b.model !== undefined) await repository.upsertSettingValue('ai.model', String(b.model).trim());
  if (b.embedding_model !== undefined) await repository.upsertSettingValue('ai.embedding_model', String(b.embedding_model).trim());
  if (b.embedding_base_url !== undefined) await repository.upsertSettingValue('ai.embedding_base_url', String(b.embedding_base_url).trim().replace(/\/+$/, ''));
  if (b.embedding_api_key !== undefined) await repository.upsertSettingValue('ai.embedding_api_key', String(b.embedding_api_key).trim());
  if (b.temperature !== undefined) await repository.upsertSettingValue('ai.temperature', String(Number(b.temperature) || 0.3));
  if (b.allow_shell !== undefined) await repository.upsertSettingValue('ai.allow_shell', b.allow_shell ? '1' : '0');
  if (b.vision_enabled !== undefined) await repository.upsertSettingValue('ai.vision_enabled', b.vision_enabled ? '1' : '0');
  const intSettings = [
    { key: 'ai.interactive_concurrency', value: b.interactive_concurrency, min: 1, max: 20, label: '对话并发' },
    { key: 'ai.batch_concurrency', value: b.batch_concurrency, min: 1, max: 20, label: '后台任务并发' },
    { key: 'ai.rpm_limit', value: b.rpm_limit, min: 0, max: 10_000, label: '每分钟请求上限' },
    { key: 'ai.tpm_limit', value: b.tpm_limit, min: 0, max: 10_000_000, label: '每分钟 Token 上限' },
  ];
  // 先整体校验、再统一写入：任一项非法时 400 返回，不留下「部分项已写、部分项被拒」。
  // 空值/非数值按「该项本次不修改」处理，不静默解释为 0（0 对 RPM/TPM 意味着取消限流）。
  const validated: Array<{ key: string; value: number }> = [];
  for (const item of intSettings) {
    if (item.value === undefined || item.value === null || item.value === '') continue;
    const value = Number(item.value);
    if (!Number.isInteger(value) || value < item.min || value > item.max) {
      fail(400, { error: `${item.label}需为 ${item.min}~${item.max} 的整数` });
    }
    validated.push({ key: item.key, value });
  }
  for (const item of validated) await repository.upsertSettingValue(item.key, String(item.value));
  if (b.decision_min_confidence !== undefined) {
    const value = Number(b.decision_min_confidence);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      fail(400, { error: '质量评审最低置信度需在 0~1 之间' });
    }
    await repository.upsertSettingValue('decision.min_confidence', String(value));
  }
  return { ok: true };
}

export async function getAiUsageSummary(days: number) {
  return loadAiUsageSummary(days);
}

/* ---------- 质量摘要定时推送 ---------- */

export async function getDigestSettings() {
  return loadDigestSettings();
}

export async function saveDigestSettings(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
) {
  try {
    const settings = await persistDigestSettings(body || {});
    logAudit(
      actorName(actor),
      'digest_settings_updated',
      'settings:digest',
      settings.enabled
        ? `质量摘要推送：每天 ${settings.time}（${settings.project_ids.length || '全部'} 个项目）`
        : '关闭质量摘要推送',
    );
    return settings;
  } catch (error) {
    fail(400, { error: error instanceof Error ? error.message : '保存失败' });
  }
}

export async function sendDigest(actor: SettingsActor) {
  const result = await deliverQualityDigest({ manual: true });
  logAudit(
    actorName(actor),
    'digest_sent_manually',
    'settings:digest',
    `手动推送质量摘要：${result.projects} 个项目 / ${result.recipients} 条通知`,
  );
  return result;
}

/* ---------- 用例生成模板 ---------- */

export function getCaseGenerationTemplateConfig() {
  return readCaseGenerationTemplateConfig();
}

export async function updateCaseGenerationTemplate(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
) {
  const action = String(body?.action || 'save');
  let result: { error: string } | ReturnType<typeof readCaseGenerationTemplateConfig>;
  let auditDetail: string;
  if (action === 'delete') {
    result = deleteTemplate(String(body?.id || ''));
    auditDetail = `删除用例生成模板 ${String(body?.id || '')}`;
  } else if (action === 'activate') {
    result = activateTemplate(String(body?.id || ''));
    auditDetail = `激活用例生成模板 ${String(body?.id || '')}`;
  } else {
    result = saveTemplate(body || {});
    auditDetail = `保存用例生成模板 ${String(body?.name || '')}`;
  }
  if ('error' in result) fail(400, { error: 'invalid_body', message: result.error });
  logAudit(actorName(actor), 'case_generation_template_updated', 'settings:case-generation-template', auditDetail);
  return result;
}

/* ---------- 通知留存策略 ---------- */

export async function getNotificationSettings(): Promise<{ retention_days: number }> {
  return { retention_days: await getNotificationRetentionDays() };
}

export async function saveNotificationSettings(
  actor: SettingsActor,
  rawDays: unknown,
): Promise<{ retention_days: number }> {
  try {
    const retentionDays = await saveNotificationRetentionDays(Number(rawDays));
    logAudit(actorName(actor), 'notification_settings_updated', 'settings:notifications', `已读通知留存：${retentionDays} 天`);
    return { retention_days: retentionDays };
  } catch (error) {
    fail(400, { error: error instanceof Error ? error.message : '保存失败' });
  }
}

/* ---------- Figma 连接器 ---------- */

function maskFigmaPat(pat: string): string {
  return pat ? `${pat.slice(0, 4)}...${pat.slice(-4)}` : '';
}

async function currentFigmaPat(): Promise<string> {
  return (await repository.findSettingValue('figma.pat') || '').trim();
}

export async function getFigmaSettings(): Promise<{ pat_configured: boolean; pat_hint: string }> {
  const pat = await currentFigmaPat();
  return { pat_configured: Boolean(pat), pat_hint: maskFigmaPat(pat) };
}

export async function saveFigmaSettings(
  actor: SettingsActor,
  rawPat: unknown,
): Promise<{ ok: true; pat_configured: boolean; pat_hint: string }> {
  const pat = String(rawPat ?? '').trim();
  await repository.upsertSettingValue('figma.pat', pat);
  logAudit(
    actorName(actor),
    'figma_pat_updated',
    'settings:figma',
    pat ? '配置 Figma 访问令牌' : '清除 Figma 访问令牌',
  );
  return { ok: true, pat_configured: Boolean(pat), pat_hint: maskFigmaPat(pat) };
}

/** 连通性测试：调 Figma /v1/me 验证令牌，不发任何业务数据。 */
export async function testFigmaConnection(): Promise<Record<string, unknown>> {
  const pat = await currentFigmaPat();
  if (!pat) return { ok: false, error: '尚未配置访问令牌' };
  try {
    const me = await fetch('https://api.figma.com/v1/me', {
      headers: { 'X-Figma-Token': pat },
      signal: AbortSignal.timeout(15_000),
    });
    if (!me.ok) return { ok: false, error: `Figma 返回错误 (${me.status})，请检查令牌` };
    const profile = await me.json() as { handle?: string; email?: string };
    return { ok: true, handle: profile?.handle || '', email: profile?.email || '' };
  } catch (error: unknown) {
    return { ok: false, error: `无法连接 Figma：${error instanceof Error ? error.message : error}` };
  }
}

/* ---------- 原型自动同步间隔 ---------- */

export function getProtoAutoSync(): { hours: number } {
  return { hours: getAutoSyncHours() };
}

export async function saveProtoAutoSync(
  actor: SettingsActor,
  rawHours: unknown,
): Promise<{ ok: true; hours: number }> {
  const hours = clampAutoSyncHours(rawHours);
  setAutoSyncHours(hours);
  logAudit(
    actorName(actor),
    'proto_autosync_updated',
    'settings:proto-autosync',
    hours > 0 ? `自动同步间隔设为 ${hours} 小时` : '关闭自动同步',
  );
  return { ok: true, hours };
}

/* ---------- 审计日志 ---------- */

export async function listAuditLogs(input: {
  action?: string;
  user?: string;
  page: number;
  pageSize: number;
}, database: AsyncQueryable = asyncDb): Promise<{ total: number; rows: repository.AuditLogRow[] }> {
  const query = { action: input.action, user: input.user };
  const total = await repository.countAuditLogs(query, database);
  const rows = await repository.listAuditLogs(query, input.pageSize, (input.page - 1) * input.pageSize, database);
  return { total, rows };
}

/* ---------- 开放 API 密钥 ---------- */

export async function listApiKeys(rawProjectId: unknown) {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, { error: '缺少项目 ID' });
  return await listOpenApiKeys(projectId);
}

export async function createApiKey(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
) {
  const projectId = Number(body?.project_id);
  const name = String(body?.name || '');
  if (!projectId || !await findProjectById(projectId)) {
    fail(400, { error: 'invalid_project', message: '项目不存在' });
  }
  try {
    const created = await createOpenApiKey(projectId, name, actor.id);
    logAudit(
      actorName(actor),
      'api_key_create',
      `project:${projectId}`,
      `密钥「${created.name}」创建（前缀 ${created.prefix}）`,
    );
    return created;
  } catch (error) {
    fail(400, { error: 'invalid_body', message: error instanceof Error ? error.message : '创建失败' });
  }
}

export async function revokeApiKey(
  actor: SettingsActor,
  rawProjectId: unknown,
  rawKeyId: unknown,
): Promise<{ ok: true }> {
  const projectId = Number(rawProjectId);
  const keyId = Number(rawKeyId);
  if (!projectId || !keyId) fail(400, { error: 'invalid_params', message: '参数不完整' });
  const revoked = await revokeOpenApiKey(projectId, keyId);
  if (!revoked) fail(404, { error: 'not_found', message: '密钥不存在或已吊销' });
  logAudit(actorName(actor), 'api_key_revoke', `project:${projectId}`, `密钥 #${keyId} 吊销`);
  return { ok: true };
}

/* ---------- 外发消息模板 ---------- */

export function getNotificationTemplates() {
  return readNotificationTemplates();
}

export async function saveNotificationTemplates(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
) {
  const { error, config } = validateTemplatesPayload(body);
  if (error || !config) fail(400, { error: 'invalid_body', message: error || '载荷无效' });
  persistNotificationTemplates(config);
  logAudit(
    actorName(actor),
    'notification_templates_updated',
    'settings:notification-templates',
    `${config.templates.length} 条外发模板`,
  );
  return config;
}

/* ---------- 备份导出 ---------- */

/**
 * 导出 JSON 备份：逐行流式写出。读取走独立只读连接上的读事务：
 * WAL 下该连接看到的是开始读取那一刻的一致快照，避免导出期间有写入时产出「表间引用对不上」的备份。
 */
export async function exportBackup(write: (chunk: string) => Promise<void>): Promise<void> {
  if (DATABASE_DRIVER === 'mysql') {
    fail(400, { error: 'backup_not_supported', message: 'MySQL 驱动下暂不支持 JSON 备份导出，请使用 mysqldump' });
  }
  let snapshot: Database.Database | null = null;
  try {
    snapshot = repository.openReadOnlySnapshot();
  } catch (error) {
    console.error('[settings] 备份一致性快照打开失败，回退为主连接读取', error);
    snapshot?.close();
    snapshot = null;
  }
  try {
    if (snapshot) await streamJsonBackup(write, snapshot);
    else await streamJsonBackup(write);
  } finally {
    snapshot?.close();
  }
}

/* ---------- 备份恢复 ---------- */

/**
 * 恢复后的派生状态修复：恢复整体替换了业务数据，内存检索索引、向量任务与自动化运行队列都不再可信。
 * 导出的备份不含向量（派生数据），因此这里为缺少向量的分块重新排队重建。
 */
async function repairDerivedStateAfterRestore(): Promise<number> {
  await resetInterruptedVectorJobs('数据恢复，任务已中断');
  invalidateAllProjectIndexes();
  // 备份里的 queued/running 运行不会有执行者（运行队列只存在于进程内存），复用启动时的回收逻辑落为终态
  await recoverInterruptedScenarioRuns();
  const projects = await repository.listProjectsWithPendingEmbeddings();
  let queued = 0;
  for (const projectId of projects) {
    try {
      // 未配置 Embedding 时 queueVectorJob 不建任务，此时如实计数，避免前端提示「已排队重建」却没有任务
      const { jobId } = await startProjectIndex(projectId);
      if (jobId === null) console.warn(`[settings] 项目 ${projectId} 缺少可用的 Embedding 配置，恢复后未排队重建索引`);
      else queued++;
    } catch (error) {
      console.error(`[settings] 项目 ${projectId} 恢复后重建索引排队失败`, error);
    }
  }
  return queued;
}

export async function restoreBackup(
  actor: SettingsActor,
  data: Record<string, unknown>,
): Promise<{ ok: true; tables: string[]; requeued_projects: number }> {
  if (DATABASE_DRIVER === 'mysql') {
    fail(400, { error: 'restore_not_supported', message: 'MySQL 驱动下暂不支持 JSON 备份恢复，请使用 mysqldump' });
  }
  // 备份表清单与导出侧同口径（派生队列表不在其中，历史备份里的这类表会被忽略后统一清空）
  const tables = backupTableNames(db).filter((table) => Array.isArray(data[table]));
  if (!tables.length) fail(400, { error: 'invalid_backup', message: 'No supported tables found' });
  try {
    // 逐表「先清空再写回」而不是「先全清再全写」：写入业务表会触发触发器往派生队列表插行，
    // 该表被处理时自己的清空动作会把这些派生行一并清掉，避免与备份行撞唯一约束（实测会直接失败）。
    // 恢复过程必然出现表间引用瞬时悬空，因此在事务外关闭外键约束，恢复完重新打开并做完整性校验。
    db.pragma('foreign_keys = OFF');
    try {
      await asyncDb.tx(async (tx) => {
        for (const table of tables) {
          const rows = (data[table] as unknown[])
            .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row))
            .map((row) => decodeBackupRow(row));
          await repository.replaceTableRows(table, rows, tx);
        }
        // 派生队列不写回：清空后由触发器按恢复后的业务数据重新生成（与向量任务同属运行时状态）
        clearDerivedQueueTables(db);
        const violations = await repository.countForeignKeyViolations(tx);
        if (violations) throw new Error(`备份内部引用不一致（${violations} 处外键冲突），已回滚`);
      });
    } finally {
      db.pragma('foreign_keys = ON');
    }
    logAudit(actorName(actor), 'backup_restore', 'database', `恢复 ${tables.length} 张表`);
    // 派生数据重建属于恢复后的收尾：它失败不影响「数据已恢复」的结论，因此只记录日志
    const requeued = await repairDerivedStateAfterRestore().catch((error: unknown) => {
      console.error('[settings] 数据恢复后的派生状态修复失败', error);
      return 0;
    });
    return { ok: true, tables, requeued_projects: requeued };
  } catch (error: any) {
    return fail(400, { error: 'restore_failed', message: error?.message || 'Restore failed' });
  }
}

/* ---------- 备份文件管理 ---------- */

export function getBackupList() {
  return { backups: readBackupList() };
}

export function createBackupNow(actor: SettingsActor) {
  const result = createBackup();
  if (!result) fail(500, { error: '备份失败，请查看服务端日志' });
  logAudit(actorName(actor), 'backup_create', result.file, `手动备份（${formatBackupSize(result.size)}）`);
  return { ok: true, backups: readBackupList() };
}

function assertBackupName(name: string): void {
  if (!/^backup_[\w\-]+$/.test(name)) fail(400, { error: '非法备份名' });
}

/** 打包备份目录为 tar：保持既有纯 Node 实现与文件名，不引入新依赖。 */
function tarPack(dir: string): Buffer {
  const files: { name: string; data: Buffer }[] = [];
  const walk = (current: string, prefix: string) => {
    for (const file of readdirSync(current)) {
      const full = join(current, file);
      const relative = prefix ? `${prefix}/${file}` : file;
      if (statSync(full).isDirectory()) walk(full, relative);
      else files.push({ name: relative, data: readFileSync(full) });
    }
  };
  walk(dir, '');
  const header = (name: string, size: number): Buffer => {
    const buf = Buffer.alloc(512);
    buf.write(name.slice(0, 100), 0, 'utf-8');
    buf.write('000644\0', 100);
    buf.write('0000000\0', 108);
    buf.write('0000000\0', 116);
    buf.write(size.toString(8).padStart(11, '0') + '\0', 124);
    buf.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
    buf.write('        ', 148);
    buf.write('0', 156);
    buf.write('ustar\0', 257);
    buf.write('00', 263);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += buf[i];
    buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return buf;
  };
  const chunks: Buffer[] = [];
  for (const file of files) {
    chunks.push(header(file.name, file.data.length));
    chunks.push(file.data);
    const padding = (512 - (file.data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

export function readBackupArchive(name: string): Buffer {
  assertBackupName(name);
  const dir = join(BACKUP_DIR, name);
  if (!existsSync(dir)) fail(404, { error: '备份不存在' });
  return tarPack(dir);
}

export function deleteBackup(actor: SettingsActor, name: string) {
  assertBackupName(name);
  rmSync(join(BACKUP_DIR, name), { recursive: true, force: true });
  logAudit(actorName(actor), 'backup_delete', name, '删除备份');
  return { ok: true, backups: readBackupList() };
}
