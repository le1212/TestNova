/** 轮次时间盒提醒：扫描进行中轮次的计划结束日期，到期前与超期时通知版本创建者。 */
import { asyncDb, now } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { createNotification, isRoundReminderDismissed, type NotificationType } from '../modules/notifications/public.js';
import { hasRoundReminderNotification, listRunningRoundSchedules } from '../modules/execution/public.js';

function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00`) - Date.parse(`${from}T00:00:00`)) / 86400000);
}

/**
 * 扫描一轮并创建提醒，返回新建通知数：
 * - end_at 在今天或明天 → round_due_soon（今日/明日到期）
 * - end_at 已过 → round_overdue（含超期天数）
 * 同一 (用户, 类型, 标题) 每天最多一条，重复扫描不会刷屏。
 */
export async function scanRoundSchedules(database: AsyncQueryable = asyncDb, today = now().slice(0, 10)): Promise<number> {
  const rounds = await listRunningRoundSchedules(database);
  let created = 0;
  for (const round of rounds) {
    const diff = dayDiff(today, String(round.end_at).slice(0, 10));
    let type: NotificationType;
    let title: string;
    if (diff < 0) {
      type = 'round_overdue';
      title = `轮次「${round.name}」已超期 ${-diff} 天`;
    } else if (diff === 0) {
      type = 'round_due_soon';
      title = `轮次「${round.name}」今日到期`;
    } else if (diff === 1) {
      type = 'round_due_soon';
      title = `轮次「${round.name}」明日到期`;
    } else {
      continue;
    }
    if (await isRoundReminderDismissed(Number(round.created_by_user_id), Number(round.round_id), type, database)) continue;
    const already = await hasRoundReminderNotification(
      Number(round.created_by_user_id),
      type,
      title,
      today,
      database,
    );
    if (already) continue;
    await createNotification({
      userId: Number(round.created_by_user_id),
      projectId: Number(round.project_id),
      versionId: Number(round.version_id),
      roundId: Number(round.round_id),
      type,
      title,
      content: `版本「${round.version_name}」的执行轮次「${round.name}」计划结束于 ${String(round.end_at).slice(0, 10)}，请关注执行进度、及时关闭或调整时间盒。`,
    }, database);
    created++;
  }
  return created;
}

/** 启动即扫一次，之后每 6 小时扫描；失败只告警，不影响主进程。 */
export function startRoundScheduleScan(): void {
  // 内部已 try/catch 兜住，返回的 Promise 不会 reject。
  const run = async (): Promise<void> => {
    try {
      const created = await scanRoundSchedules();
      if (created) console.log(`[rounds] 时间盒提醒：新建 ${created} 条通知`);
    } catch (e) {
      console.warn(`[rounds] 时间盒提醒扫描失败: ${e instanceof Error ? e.message : e}`);
    }
  };
  void run();
  const timer = setInterval(() => void run(), 6 * 3600 * 1000);
  timer.unref?.();
}
