import dayjs from 'dayjs';
import type { VersionView } from '../model/types';

/** 把列表接口的原始行换算成卡片需要的窗口/进度/状态视图。 */
export function buildVersionView(raw: any): VersionView {
  const rounds: Array<{ id: number; name: string; status: string }> = (Array.isArray(raw.rounds) ? raw.rounds : []).map((r: any) => ({ id: Number(r.id), name: String(r.name), status: String(r.status) }));
  const versionTotal = Number(raw.case_count || 0);
  const total = Number(raw.latest_round_case_count || raw.case_count || 0);
  const executed = Number(raw.exec_count || 0);
  const passed = Number(raw.pass_count || 0);
  const failed = Number(raw.fail_count || 0);
  const skipped = Number(raw.skip_count || 0);
  const blocked = Number(raw.blocked_count || 0);
  const openFailed = Number(raw.open_fail_count || 0);
  const cumulative = {
    executed: Number(raw.cum_exec_count || 0),
    passed: Number(raw.cum_pass_count || 0),
    failed: Number(raw.cum_fail_count || 0),
    skipped: Number(raw.cum_skip_count || 0),
    blocked: Number(raw.cum_blocked_count || 0),
  };
  const execRate = total ? Math.round((executed / total) * 100) : 0;
  const passRate = executed ? Math.round((passed / executed) * 100) : null;
  const hasRunning = rounds.some((r) => r.status === 'running');
  const allClosed = rounds.length > 0 && rounds.every((r) => r.status === 'closed');

  const today = dayjs();
  const planStart = raw.plan_start ? dayjs(raw.plan_start) : null;
  const planEnd = raw.plan_end ? dayjs(raw.plan_end) : null;
  const hasPlan = Boolean(planStart && planEnd && !planEnd.isBefore(planStart));
  let windowPct = 0;
  let windowLeft = '';
  let windowOverdue = false;
  let windowDue = false;
  if (hasPlan && planStart && planEnd) {
    const span = Math.max(planEnd.diff(planStart, 'day'), 1);
    windowPct = Math.min(100, Math.max(0, Math.round((today.diff(planStart, 'day') / span) * 100)));
    const left = planEnd.diff(today, 'day');
    if (left < 0) { windowOverdue = true; windowLeft = `已超期 ${-left} 天`; }
    else if (left === 0) { windowDue = true; windowLeft = '今天截止'; }
    else { windowDue = left <= 3; windowLeft = `剩余 ${left} 天`; }
  }

  const released = String(raw.status || 'active') === 'released';
  // 已发布版本只留历史快照语义：不再提示超期/临期/进度落后
  if (released) { windowOverdue = false; windowDue = false; windowLeft = ''; }

  let stateKey: string;
  let stateLabel: string;
  if (released) { stateKey = 'released'; stateLabel = '已发布'; }
  else if (!raw.case_count && !total) { stateKey = 'no-cases'; stateLabel = '待圈选用例'; }
  else if (allClosed && total > 0 && executed >= total) { stateKey = 'done'; stateLabel = '已完成'; }
  else if (windowOverdue) { stateKey = 'overdue'; stateLabel = '已超期'; }
  else if (hasRunning) { stateKey = 'running'; stateLabel = '进行中'; }
  else if (!rounds.length) { stateKey = 'ready'; stateLabel = '待开始'; }
  else { stateKey = 'stalled'; stateLabel = '待下一轮'; }
  const lagging = !released && hasPlan && windowPct > 0 && executed < total && execRate < windowPct && stateKey !== 'done';

  return {
    raw, total, executed, passed, failed, skipped, blocked, versionTotal, openFailed, cumulative, execRate, passRate, rounds, hasRunning,
    statsRoundName: String(raw.latest_round_name || ''),
    released, stateKey, stateLabel, hasPlan, windowPct, windowLeft, windowOverdue, windowDue, lagging,
    lastActivity: (raw.last_activity_at || raw.created_at || '').slice(0, 16),
  };
}
