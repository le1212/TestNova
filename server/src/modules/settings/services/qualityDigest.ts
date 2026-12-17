/**
 * 质量摘要定时推送：每天固定时间把「进行中轮次 / 近 24 小时执行 / 未闭环缺陷 / 需求点覆盖」
 * 四项确定性指标落成站内通知，按项目发给项目成员。
 *
 * 投递通道复用既有通知链路：notifications 插入后由企业微信/飞书派发器按机器人绑定自动转发，
 * 本服务不直接调 webhook，也不引入第二套推送实现。摘要只报告数据库算出的数字，不做 AI 生成，
 * 保证无人值守场景下稳定、可复算。
 *
 * SQL 位于 repositories/coverageDigest.ts（统计）、repositories/settings.ts（KV）与 repositories/projects.ts（项目）。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, AsyncDatabase } from '../../../db/async.js';
import { createNotifications } from '../../notifications/public.js';
import { OPEN_DEFECT_STATUSES } from '../../../defectStatuses.js';
import { findProjectById } from '../../projects/index.js';
import { findSettingValue, upsertSettingValue } from '../repositories/settingsStore.js';
import {
  countRequirementPointCoverageForDigest,
  listActiveProjectIds,
  listActiveProjectMemberIds,
  listOpenDefectCounts,
  listRunningRoundsForDigest,
  summarizeLastDayExecutions,
} from '../repositories/coverageDigest.js';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEFAULT_TIME = '09:00';

/** 设置读写走注入库：摘要配置属于业务数据，测试必须与真实设置隔离（不借用全局 getSetting）。 */
async function readSetting(database: AsyncQueryable, key: string): Promise<string | null> {
  return findSettingValue(key, database);
}

async function writeSetting(database: AsyncQueryable, key: string, value: string): Promise<void> {
  await upsertSettingValue(key, value, database);
}

export interface DigestSettings {
  enabled: boolean;
  time: string;
  /** 空数组 = 全部项目（每个项目分别出摘要）。 */
  project_ids: number[];
}

function parseProjectIds(value: string | null): number[] {
  try {
    const parsed: unknown = JSON.parse(value || '[]');
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  } catch {
    return [];
  }
}

export async function getDigestSettings(database: AsyncQueryable = asyncDb): Promise<DigestSettings> {
  const time = (await readSetting(database, 'digest.time')) || '';
  return {
    enabled: (await readSetting(database, 'digest.enabled')) === '1',
    time: TIME_PATTERN.test(time) ? time : DEFAULT_TIME,
    project_ids: parseProjectIds(await readSetting(database, 'digest.project_ids')),
  };
}

/** 保存摘要配置：时间格式非法直接拒绝，项目 ID 去重排序。 */
export async function saveDigestSettings(input: { enabled?: unknown; time?: unknown; project_ids?: unknown }, database: AsyncQueryable = asyncDb): Promise<DigestSettings> {
  const time = String(input.time ?? '').trim() || DEFAULT_TIME;
  if (!TIME_PATTERN.test(time)) {
    throw new Error('推送时间格式应为 HH:mm（24 小时制）');
  }
  const ids = Array.isArray(input.project_ids)
    ? [...new Set(input.project_ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b)
    : [];
  await writeSetting(database, 'digest.enabled', input.enabled ? '1' : '0');
  await writeSetting(database, 'digest.time', time);
  await writeSetting(database, 'digest.project_ids', JSON.stringify(ids));
  return getDigestSettings(database);
}

interface ProjectDigest {
  title: string;
  content: string;
}

/** 单个项目的摘要文本；项目不存在返回 null。 */
export async function buildProjectDigest(database: AsyncQueryable, projectId: number, now = new Date()): Promise<ProjectDigest | null> {
  const project = await findProjectById(projectId, database);
  if (!project) return null;
  const rounds = await listRunningRoundsForDigest(projectId, database);
  const lastDay = await summarizeLastDayExecutions(projectId, database);
  const openDefects = await listOpenDefectCounts(projectId, OPEN_DEFECT_STATUSES, database);
  const coverage = await countRequirementPointCoverageForDigest(projectId, database);

  const lines: string[] = [`${now.toLocaleDateString('sv-SE')} 质量摘要`];
  if (rounds.length) {
    const parts = rounds.map((round) => {
      const total = Number(round.total || 0);
      const executed = Number(round.executed || 0);
      const rate = total ? Math.round((executed / total) * 100) : 0;
      return `${round.name} ${rate}%（${executed}/${total}）`;
    });
    lines.push(`执行中的轮次：${parts.join(' · ')}`);
  } else {
    lines.push('执行中的轮次：当前没有进行中的轮次');
  }
  lines.push(`近 24 小时：失败 ${Number(lastDay?.failed || 0)} · 阻塞 ${Number(lastDay?.blocked || 0)}`);
  const defectTotal = openDefects.reduce((sum, row) => sum + Number(row.n), 0);
  const defectParts = ['P0', 'P1', 'P2', 'P3']
    .map((priority) => {
      const row = openDefects.find((item) => item.priority === priority);
      return row ? `${priority} ${Number(row.n)}` : null;
    })
    .filter((item): item is string => Boolean(item));
  lines.push(`未闭环缺陷：${defectParts.length ? defectParts.join(' · ') : '无'}（共 ${defectTotal}）`);
  const coverageTotal = Number(coverage?.total || 0);
  const coverageCovered = Number(coverage?.covered || 0);
  lines.push(`需求点覆盖：${coverageTotal ? Math.round((coverageCovered / coverageTotal) * 100) : 0}%（${coverageCovered}/${coverageTotal}）`);
  return { title: `质量摘要 · ${project.name}`, content: lines.join('\n') };
}

/**
 * 生成并投递摘要：按项目取成员逐个落站内通知（同一项目当天多次触发会被企微派发器 120 秒窗口去重，
 * 站内通知按用户各留一条，便于个人回看）。返回覆盖项目数与通知条数。
 */
export async function deliverQualityDigest(
  options: { manual?: boolean } = {},
  database: AsyncDatabase = asyncDb,
): Promise<{ projects: number; recipients: number }> {
  const settings = await getDigestSettings(database);
  const projectIds = settings.project_ids.length
    ? settings.project_ids
    : await listActiveProjectIds(database);
  let recipients = 0;
  let deliveredProjects = 0;
  // 整批投递放同一事务：要么全部落通知，要么全部不落，避免部分成员收到、部分没收到
  await database.tx(async (tx) => {
    for (const projectId of projectIds) {
      const digest = await buildProjectDigest(tx, projectId);
      if (!digest) continue;
      const members = await listActiveProjectMemberIds(projectId, tx);
      if (!members.length) continue;
      deliveredProjects += 1;
      await createNotifications(members, {
        projectId,
        type: 'quality_digest',
        title: digest.title,
        content: digest.content,
      }, tx);
      recipients += members.length;
    }
    if (!options.manual) {
      await writeSetting(tx, 'digest.last_run_date', new Date().toLocaleDateString('sv-SE'));
    }
  });
  return { projects: deliveredProjects, recipients };
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** 每分钟检查一次：到点且今天未推送过才执行；进程重启后按记录日期补判断，不依赖内存状态。 */
export function startQualityDigestScheduler(): void {
  if (timer) return;
  // 内部 try/catch 兜住，返回的 Promise 不会 reject。
  const tick = async (): Promise<void> => {
    if (running) return;
    try {
      const settings = await getDigestSettings();
      if (!settings.enabled) return;
      const now = new Date();
      const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      // 当天到点后补发：事件循环被长任务阻塞错过整分钟时不至于跳过整天；当天已发过则不再重复
      if (stamp < settings.time) return;
      if ((await readSetting(asyncDb, 'digest.last_run_date')) === now.toLocaleDateString('sv-SE')) return;
      running = true;
      try {
        const result = await deliverQualityDigest();
        console.log(`[digest] 质量摘要已推送：${result.projects} 个项目 / ${result.recipients} 条通知`);
      } finally {
        running = false;
      }
    } catch (error) {
      running = false;
      console.error('[digest] 质量摘要推送失败：', error instanceof Error ? error.message : error);
    }
  };
  timer = setInterval(() => void tick(), 60_000);
}
