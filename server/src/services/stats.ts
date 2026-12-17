/**
 * 统计与报告应用服务：版本统计装配、报告数据装配、Word/计划报告编排与 AI 叙事调用。
 * 数据访问全部下沉到 repositories/stats.ts；本文件不含 SQL。
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '../errors.js';
import { asyncDb, EXPORT_DIR } from '../db.js';
import { isSystemAdminUser, type AuthedUser } from '../auth.js';
import { hasPermissionAsync } from '../rbac.js';
import { logAudit } from '../modules/platform/public.js';
import { SCENARIO_KIND_LABELS, scenarioCoverageByProject, type ScenarioCoverage } from '../modules/requirements/index.js';
import { buildVersionReportDocx } from './reportDocx.js';
import { updateDocxTocWithWps } from './wpsDocx.js';
import { buildVersionPlanDocx } from './planDocx.js';
import type { ReportAiInsight } from './reportGenerator.js';
import { runCapability } from '../ai/capabilities/index.js';
import type { CapabilityContext } from '../ai/capabilities/index.js';
import * as statsRepo from '../repositories/stats.js';
import { countVersionCases, listEndpointStatsByVersionId, listExecResultCountsByRoundIds } from '../modules/execution/index.js';

export type StatsActor = Pick<AuthedUser, 'id' | 'username' | 'display_name' | 'role' | 'is_system_admin'>;

export interface VersionRoundStat {
  round: statsRepo.RoundRow;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  executed: number;
  pass_rate: number;
  [key: string]: unknown;
}

export interface VersionStats {
  version: statsRepo.VersionRow;
  total_cases: number;
  round_stats: VersionRoundStat[];
  by_module: statsRepo.ModuleStatRow[];
  by_endpoint: statsRepo.EndpointStatRow[];
  unexecuted: statsRepo.UnexecutedCaseRow[];
  failed_cases: statsRepo.VersionFailedCaseRow[];
  scenario_coverage: ScenarioCoverage;
}

export interface ReportRoundStats {
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  executed: number;
  pass_rate: number;
  [key: string]: number;
}

export interface ReportRoundData {
  round: statsRepo.RoundRow;
  stats: ReportRoundStats;
  failed: statsRepo.RoundFailedCaseRow[];
  byEndpoint: statsRepo.EndpointStatRow[];
}

export interface VersionReportData {
  version: statsRepo.VersionRow;
  totalCases: number;
  rounds: statsRepo.RoundRow[];
  roundData: ReportRoundData[];
  coverage: ScenarioCoverage;
  generatedAt: string;
}

function canUseAi(actor: StatsActor | undefined): actor is StatsActor {
  return Boolean(actor && (['admin', 'member'].includes(actor.role) || isSystemAdminUser(actor)));
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function safeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

/**
 * 版本级统计/报告的统一入口守卫：先按版本定位归属项目（不存在直接 404），
 * 再按用途校验项目权限。读统计/计划报告 = report.read；生成验收报告（写文件）= report.export。
 * 跨项目与不存在同形 404：无权访问该项目版本时按「版本不存在」返回，不泄露存在性。
 */
async function requireVersionAccess(
  actor: StatsActor | undefined,
  versionId: number,
  permission: string,
): Promise<statsRepo.VersionRow> {
  const version = await statsRepo.findVersionByIdSync(versionId);
  if (!version || !actor || !(await hasPermissionAsync(actor.id, permission, version.project_id))) {
    throw new ApiError(404, '版本不存在');
  }
  return version;
}

/** E2E 覆盖标签：有整链用例才算覆盖。 */
function scenarioE2eLabel(row: { e2e_covered: boolean; e2e_case_count: number }): string {
  return row.e2e_covered ? `已覆盖（${row.e2e_case_count} 条）` : '未覆盖';
}

/** 步骤点覆盖标签：未挂需求点 / 已覆盖 / 未覆盖（已覆盖点数/关联点数）。 */
function scenarioPointLabel(row: { linked_count: number; point_covered: boolean; covered_point_count: number }): string {
  if (!row.linked_count) return '未挂需求点';
  return row.point_covered ? `已覆盖（${row.covered_point_count}/${row.linked_count}）` : `未覆盖（${row.covered_point_count}/${row.linked_count}）`;
}

function emptyResultCounts(): Record<string, number> {
  return { passed: 0, failed: 0, blocked: 0, skipped: 0 };
}

/** 版本统计：轮次趋势、模块/端分布、未执行与失败明细。 */
export async function getVersionStats(actor: StatsActor, versionId: number): Promise<VersionStats> {
  const version = await requireVersionAccess(actor, versionId, 'report.read');

  const totalCases = await countVersionCases(versionId);
  const rounds = await statsRepo.listRoundsByVersionId(versionId);

  // 单趟聚合：一次 GROUP BY round_id, result 取回全部轮次统计，替代逐轮一条 GROUP BY 的 N+1
  const roundIdToStats = new Map<number, Record<string, number>>();
  if (rounds.length) {
    const byResult = await listExecResultCountsByRoundIds(rounds.map((round) => round.id));
    for (const row of byResult) {
      const stats = roundIdToStats.get(row.round_id) || emptyResultCounts();
      stats[row.result] = Number(row.n);
      roundIdToStats.set(row.round_id, stats);
    }
  }

  const roundStats: VersionRoundStat[] = rounds.map((round) => {
    const stats = roundIdToStats.get(round.id) || emptyResultCounts();
    stats.executed = Object.values(stats).reduce((sum, value) => sum + value, 0);
    stats.pass_rate = stats.executed ? Math.round((stats.passed / stats.executed) * 100) : 0;
    return { round, ...stats } as VersionRoundStat;
  });

  return {
    version,
    total_cases: totalCases,
    round_stats: roundStats,
    by_module: await statsRepo.listModuleStatsByVersionId(versionId),
    by_endpoint: await listEndpointStatsByVersionId(versionId),
    unexecuted: await statsRepo.listUnexecutedCasesByVersionId(versionId),
    failed_cases: await statsRepo.listFailedCasesByVersionId(versionId, 200),
    scenario_coverage: await scenarioCoverageByProject(version.project_id),
  };
}

async function assembleVersionReportData(version: statsRepo.VersionRow): Promise<VersionReportData> {
  const versionId = version.id;
  const totalCases = await countVersionCases(versionId);
  const rounds = await statsRepo.listRoundsByVersionId(versionId);
  const roundData: ReportRoundData[] = [];
  for (const round of rounds) {
    const byResult = await statsRepo.listExecResultCountsByRoundId(round.id);
    const stats: ReportRoundStats = { passed: 0, failed: 0, blocked: 0, skipped: 0, executed: 0, pass_rate: 0 };
    for (const row of byResult) stats[row.result] = Number(row.n);
    stats.executed = Object.values(stats).reduce((sum, value) => sum + value, 0);
    stats.pass_rate = stats.executed ? Math.round((stats.passed / stats.executed) * 100) : 0;
    roundData.push({
      round,
      stats,
      failed: await statsRepo.listFailedCasesByRoundId(round.id),
      byEndpoint: await statsRepo.listEndpointStatsByRoundId(round.id),
    });
  }
  return {
    version,
    totalCases,
    rounds,
    roundData,
    coverage: await scenarioCoverageByProject(version.project_id),
    generatedAt: new Date().toLocaleString('sv-SE').replace('T', ' '),
  };
}

export function renderVersionReportHtml(data: VersionReportData): string {
  const { version, totalCases, rounds, roundData, coverage, generatedAt } = data;
  const esc = escapeHtml;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>测试报告 - ${esc(version.name)}</title>
<style>
  body { font-family: -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; color: #24292f; margin: 0; background: #f5f6f8; }
  .wrap { max-width: 960px; margin: 0 auto; padding: 40px 24px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .meta { color: #59636e; font-size: 13px; margin-bottom: 24px; }
  .cards { display: flex; gap: 12px; margin-bottom: 28px; flex-wrap: wrap; }
  .card { background: #fff; border: 1px solid #e4e7ec; border-radius: 8px; padding: 14px 20px; min-width: 100px; }
  .card .num { font-size: 24px; font-weight: 600; }
  .card .lbl { color: #59636e; font-size: 12px; margin-top: 2px; }
  h2 { font-size: 16px; border-bottom: 1px solid #e4e7ec; padding-bottom: 8px; margin: 28px 0 12px; }
  table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e4e7ec; border-radius: 8px; overflow: hidden; font-size: 13px; }
  th { background: #fafbfc; text-align: left; padding: 8px 12px; border-bottom: 1px solid #e4e7ec; }
  td { padding: 8px 12px; border-bottom: 1px solid #f0f1f4; vertical-align: top; }
  .fail { color: #c0392b; font-weight: 600; }
  .pass { color: #2e8b57; font-weight: 600; }
  .skip { color: #8a8f98; }
  .block { color: #d98e32; font-weight: 600; }
  .note { color: #59636e; white-space: pre-wrap; font-size: 12px; }
  a { color: #2f4a7d; }
  .foot { color: #8a8f98; font-size: 12px; margin-top: 32px; text-align: center; }
</style>
</head>
<body>
<div class="wrap">
  <h1>测试报告 - ${esc(version.name)}</h1>
  <div class="meta">版本 ${esc(version.code || '-')} · 负责人 ${esc(version.owner || '-')} · 用例总数 ${totalCases} · 轮次 ${rounds.length} · 生成于 ${generatedAt}</div>
  ${roundData.map(({ round, stats, failed, byEndpoint }) => `
  <div class="cards">
    <div class="card"><div class="num">${stats.passed}</div><div class="lbl">通过</div></div>
    <div class="card"><div class="num" style="color:#c0392b">${stats.failed}</div><div class="lbl">失败</div></div>
    <div class="card"><div class="num" style="color:#d98e32">${stats.blocked}</div><div class="lbl">阻塞</div></div>
    <div class="card"><div class="num" style="color:#8a8f98">${stats.skipped}</div><div class="lbl">跳过</div></div>
    <div class="card"><div class="num">${stats.executed}</div><div class="lbl">已执行</div></div>
    <div class="card"><div class="num" style="color:${stats.pass_rate >= 80 ? '#2e8b57' : stats.pass_rate >= 50 ? '#d98e32' : '#c0392b'}">${stats.pass_rate}%</div><div class="lbl">通过率</div></div>
  </div>
  <h2>${esc(round.name)} - 按端统计</h2>
  ${byEndpoint.length ? `<table><tr><th>端</th><th>通过</th><th>失败</th><th>已执行</th></tr>${byEndpoint.map((b) => `
    <tr><td>${esc(b.endpoint)}</td><td class="pass">${b.passed}</td><td class="fail">${b.failed}</td><td>${b.executed}</td></tr>`).join('')}</table>` : '<p class="meta">暂无执行数据</p>'}
  <h2>${esc(round.name)} - 失败用例明细（${stats.failed}）</h2>
  ${stats.failed ? `<table><tr><th>用例</th><th>执行人</th><th>时间</th><th>备注</th><th>缺陷链接</th></tr>${failed.map((f) => `
    <tr>
      <td>${esc(f.title)}${f.endpoint_name ? ` <span class="meta">[${esc(f.endpoint_name)}]</span>` : ''}</td>
      <td>${esc(f.executor || '')}</td>
      <td>${esc(f.executed_at || '')}</td>
      <td class="note">${esc(f.note || '')}</td>
      <td>${f.defect_url ? `<a href="${esc(f.defect_url)}" target="_blank">打开缺陷</a>` : '—'}</td>
    </tr>`).join('')}</table>` : '<p class="meta">无失败用例</p>'}
  `).join('')}
  <h2>业务场景覆盖</h2>
  ${coverage.total ? `<div class="cards">
    <div class="card"><div class="num">${coverage.total}</div><div class="lbl">场景总数</div></div>
    <div class="card"><div class="num pass">${coverage.e2e_covered}</div><div class="lbl">E2E 覆盖</div></div>
    <div class="card"><div class="num" style="color:${coverage.e2e_rate >= 80 ? '#2e8b57' : coverage.e2e_rate >= 50 ? '#d98e32' : '#c0392b'}">${coverage.e2e_rate}%</div><div class="lbl">E2E 覆盖率</div></div>
    <div class="card"><div class="num pass">${coverage.point_covered}</div><div class="lbl">步骤点覆盖</div></div>
    <div class="card"><div class="num" style="color:${coverage.point_rate >= 80 ? '#2e8b57' : coverage.point_rate >= 50 ? '#d98e32' : '#c0392b'}">${coverage.point_rate}%</div><div class="lbl">步骤点覆盖率</div></div>
  </div>
  <p class="meta">E2E 覆盖 = 至少一条用例串起场景全链路；步骤点覆盖 = 场景关联的每个需求点都有用例，二者不可互相替代。</p>
  <table><tr><th>场景</th><th>类型</th><th>需求文档</th><th>E2E</th><th>步骤点</th></tr>${coverage.scenarios.map((s) => `
    <tr><td>${esc(s.name)}</td><td>${esc(SCENARIO_KIND_LABELS[s.kind] || s.kind)}</td><td>${esc(s.requirement_name)}</td><td class="${s.e2e_covered ? 'pass' : 'fail'}">${esc(scenarioE2eLabel(s))}</td><td class="${s.point_covered ? 'pass' : 'fail'}">${esc(scenarioPointLabel(s))}</td></tr>`).join('')}</table>` : '<p class="meta">暂无业务场景</p>'}
  <div class="foot">报告由测试管理系统自动生成</div>
</div>
</body>
</html>`;
}

export function renderVersionReportMarkdown(data: VersionReportData): string {
  const { version, totalCases, rounds, roundData, coverage, generatedAt } = data;
  const lines: string[] = [];
  lines.push(`# 测试报告 - ${version.name}`, '');
  lines.push(`- 项目版本：${version.code || '-'}`);
  lines.push(`- 负责人：${version.owner || '-'}`);
  lines.push(`- 用例总数：${totalCases}`);
  lines.push(`- 执行轮次：${rounds.length}`);
  lines.push(`- 生成时间：${generatedAt}`);
  lines.push('');
  for (const { round, stats, failed, byEndpoint } of roundData) {
    lines.push(`## ${round.name}`, '');
    lines.push(`| 通过 | 失败 | 阻塞 | 跳过 | 已执行 | 通过率 |`);
    lines.push(`| --- | --- | --- | --- | --- | --- |`);
    lines.push(`| ${stats.passed} | ${stats.failed} | ${stats.blocked} | ${stats.skipped} | ${stats.executed} | ${stats.pass_rate}% |`);
    lines.push('');
    if (byEndpoint.length) {
      lines.push(`### ${round.name} - 按端统计`, '');
      lines.push(`| 端 | 通过 | 失败 | 已执行 |`);
      lines.push(`| --- | --- | --- | --- |`);
      for (const b of byEndpoint) lines.push(`| ${b.endpoint} | ${b.passed} | ${b.failed} | ${b.executed} |`);
      lines.push('');
    }
    if (failed.length) {
      lines.push(`### ${round.name} - 失败用例明细`, '');
      for (const f of failed) {
        lines.push(`- **${f.title}**${f.endpoint_name ? `（端：${f.endpoint_name}）` : ''}（ID: ${f.id}）执行时间 ${f.executed_at}`);
        if (f.note) lines.push(`  - 备注：${f.note}`);
        if (f.defect_url) lines.push(`  - 缺陷链接：${f.defect_url}`);
      }
      lines.push('');
    }
  }
  lines.push('## 业务场景覆盖', '');
  if (!coverage.total) {
    lines.push('- 暂无业务场景数据，覆盖率不可计算。', '');
  } else {
    lines.push(`- 场景总数：${coverage.total}`);
    lines.push(`- E2E 覆盖：${coverage.e2e_covered}（${coverage.e2e_rate}%）`);
    lines.push(`- 步骤点覆盖：${coverage.point_covered}（${coverage.point_rate}%）`);
    lines.push('', '> E2E 覆盖 = 至少一条用例串起场景全链路；步骤点覆盖 = 场景关联的每个需求点都有用例，二者不可互相替代。', '');
    lines.push(`| 场景 | 类型 | 需求文档 | E2E | 步骤点 |`);
    lines.push(`| --- | --- | --- | --- | --- |`);
    for (const s of coverage.scenarios) {
      lines.push(`| ${s.name} | ${SCENARIO_KIND_LABELS[s.kind] || s.kind} | ${s.requirement_name} | ${scenarioE2eLabel(s)} | ${scenarioPointLabel(s)} |`);
    }
    lines.push('');
  }
  lines.push('---');
  lines.push(`*报告由测试管理系统自动生成*`);
  return lines.join('\n');
}

/** 生成版本报告文件：docx 走 Word 版式（可叠加 AI 叙事），html/markdown 走统计模板。 */
export async function generateVersionReport(
  versionId: number,
  rawFormat: unknown,
  options: { actor?: StatsActor; ai?: boolean },
): Promise<{ file: string; format: 'docx' | 'html' | 'md' }> {
  // 报告落 EXPORT_DIR 供下载，属于导出动作：report.export（读报告内容所需权限已含在守卫内）。
  const version = await requireVersionAccess(options.actor, versionId, 'report.export');
  const format = String(rawFormat || 'md');
  const actor = options.actor;

  if (format === 'docx') {
    let ai: ReportAiInsight | null = null;
    if (options.ai) {
      // AI 叙事是计费动作，与报告页 /generate 同门槛（authRequired 已拦禁用账号）
      if (!canUseAi(actor)) throw new ApiError(403, '无权限使用 AI 增强');
      try {
        // 能力内部会重新聚合同一版本数据；这里不再提前 buildReportData，避免大版本重复全表扫描
        const payload = { project_id: version.project_id, version_id: versionId, mode: 'docx' };
        const capability: CapabilityContext = {
          projectId: 0,
          userKey: actor.id,
          userName: actor.display_name || actor.username,
          userRole: actor.role,
          database: asyncDb,
          payload,
          audit: (action, detail, auditProjectId) => logAudit(
            actor.display_name || actor.username,
            action,
            `project:${auditProjectId}`,
            detail,
          ),
        };
        const result = await runCapability('report-narrative', payload, capability);
        ai = result.data as ReportAiInsight;
      } catch (error) {
        console.warn(`[stats] Word 报告 AI 叙事生成失败，使用规则模板: ${error instanceof Error ? error.message : error}`);
      }
    }
    try {
      const raw = await buildVersionReportDocx(versionId, { operator: actor?.display_name || actor?.username, ai });
      // WPS 不会自动更新目录域，导出时先由本机 WPS 把页码烘焙进目录；失败自动退回未更新版本。
      const buffer = await updateDocxTocWithWps(raw);
      const filename = `测试报告_p${version.project_id}_${safeFilename(version.name)}_${Date.now()}.docx`;
      writeFileSync(join(EXPORT_DIR, filename), buffer);
      return { file: filename, format: 'docx' };
    } catch (error) {
      const message = (error as { message?: unknown } | null)?.message || '未知错误';
      throw new ApiError(500, `生成 Word 报告失败：${message}`, { error: `生成 Word 报告失败：${message}` });
    }
  }

  const data = await assembleVersionReportData(version);
  if (format === 'html') {
    const html = renderVersionReportHtml(data);
    const filename = `report_p${version.project_id}_${safeFilename(version.name)}_${Date.now()}.html`;
    writeFileSync(join(EXPORT_DIR, filename), html, 'utf-8');
    return { file: filename, format: 'html' };
  }

  const markdown = renderVersionReportMarkdown(data);
  const filename = `report_p${version.project_id}_${safeFilename(version.name)}_${Date.now()}.md`;
  writeFileSync(join(EXPORT_DIR, filename), markdown, 'utf-8');
  return { file: filename, format: 'md' };
}

/** 测试计划报告（P2）：多轮聚合 + 准出结果 + 风险登记，与版本报告互相独立。 */
export async function generatePlanReport(
  versionId: number,
  options: { actor?: StatsActor },
): Promise<{ file: string; format: 'docx' }> {
  // 文件写入 EXPORT_DIR 属于报告导出：必须额外持 report.export，不能只凭 report.read 获取可下载文件。
  const version = await requireVersionAccess(options.actor, versionId, 'report.export');
  try {
    const buffer = await buildVersionPlanDocx(asyncDb, versionId, {
      operator: options.actor?.display_name || options.actor?.username,
    });
    const filename = `测试计划报告_p${version.project_id}_${safeFilename(version.name)}_${Date.now()}.docx`;
    writeFileSync(join(EXPORT_DIR, filename), buffer);
    return { file: filename, format: 'docx' };
  } catch (error) {
    const message = (error as { message?: unknown } | null)?.message || '未知错误';
    throw new ApiError(500, `生成计划报告失败：${message}`, { error: `生成计划报告失败：${message}` });
  }
}
