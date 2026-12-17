/** 测试报告生成服务：按版本（可指定单轮）聚合执行数据并渲染报告。数字全部来自统计，AI 仅撰写叙事内容。 */
import { asyncDb } from '../db.js';
import { SCENARIO_KIND_LABELS, scenarioCoverageByProject, type ScenarioCoverage } from '../modules/requirements/index.js';
import { computeVersionAcceptance, type VersionAcceptance } from './versionAcceptance.js';
import {
  countActiveVersionCases,
  countDistinctExecutedCasesByRounds,
  listExecEndpointStatsByRound,
  listFailedCasesByRound,
  listVersionCasesWithModule,
} from '../repositories/reports.js';
import { listExecResultCountsByRoundId, listRoundsByVersionId } from '../repositories/stats.js';
import { findVersionByIdSync } from '../modules/versions/index.js';

/** AI 撰写的叙事内容；任一字段可为空串，渲染时逐字段回退统计模板。 */
export interface ReportAiInsight {
  summary: string;
  /** 测试范围解读（1.2）。 */
  scope?: string;
  /** 测试方法与工具解读（1.5）。 */
  method?: string;
  /** 用例资产结构分析（2.1）。 */
  asset?: string;
  /** 执行结果分析（2.3）。 */
  result?: string;
  /** 按被测端的结果解读，键为端名（3.x）。 */
  endpoints?: Record<string, string>;
  /** 缺陷分析（4.x）。 */
  defects?: string;
  /** 遗留问题与风险分析（5.x）。 */
  risks?: string;
  assessment: string;
  /** 总体结论（6.2）。 */
  conclusion?: string;
  /** 后续建议（第 7 章）。 */
  conclusions: string[];
}

export interface EndpointStat {
  endpoint: string;
  passed: number;
  failed: number;
  executed: number;
}

export interface FailedCase {
  roundId: number;
  roundName: string;
  title: string;
  endpointName: string | null;
  executor: string;
  executedAt: string;
  note: string;
  defectNo: string | null;
  defectUrl: string | null;
}

export interface RoundStat {
  id: number;
  name: string;
  status: string;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  executed: number;
  passRate: number;
  byEndpoint: EndpointStat[];
  failedCases: FailedCase[];
}

export interface ReportData {
  version: any;
  round: { id: number; name: string } | null;
  totalCases: number;
  testedCases: number;
  rounds: RoundStat[];
  totals: { passed: number; failed: number; blocked: number; skipped: number; executed: number; passRate: number; executeRate: number };
  /** 版本验收口径（跨轮次最新结论）；指定单轮报告为 null（单轮仅对该批次负责）。 */
  acceptance: VersionAcceptance | null;
  unexecuted: { id: number; title: string; priority: string; module_name: string | null }[];
  coverage: ScenarioCoverage;
  generatedAt: string;
}

const ROUND_STATUS_LABEL: Record<string, string> = { running: '进行中', closed: '已关闭' };

/** 通过率保留一位小数：整数取整会把 99.7% 显示成 100%，与失败/跳过条数自相矛盾。 */
const rate1 = (part: number, total: number): number => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);

/** 表格单元格转义：竖线与换行会破坏 Markdown 表格结构。 */
function escCell(value: unknown): string {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function passRateLevel(rate: number): string {
  return rate >= 80 ? '通过率达标' : rate >= 50 ? '通过率偏低' : '通过率不达标';
}

export async function buildReportData(versionId: number, roundId: number | null = null): Promise<ReportData | null> {
  const version = await findVersionByIdSync(versionId, asyncDb);
  if (!version) return null;

  const allRounds = await listRoundsByVersionId(versionId, asyncDb);
  const rounds = roundId ? allRounds.filter((row) => Number(row.id) === Number(roundId)) : allRounds;
  if (roundId && !rounds.length) return null;

  const roundStats: RoundStat[] = [];
  for (const r of rounds) {
    const byResult = await listExecResultCountsByRoundId(r.id, asyncDb);
    const counts: Record<string, number> = { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    for (const x of byResult) counts[x.result] = x.n;
    const executed = Object.values(counts).reduce((a, b) => a + b, 0);
    const endpointRows = await listExecEndpointStatsByRound(r.id, asyncDb);
    const byEndpoint: EndpointStat[] = endpointRows.map((row) => ({
      endpoint: row.endpoint,
      passed: Number(row.passed || 0),
      failed: Number(row.failed || 0),
      executed: Number(row.passed || 0) + Number(row.failed || 0) + Number(row.blocked || 0) + Number(row.skipped || 0),
    }));
    const failedCases = await listFailedCasesByRound(r.id, asyncDb) as FailedCase[];
    roundStats.push({
      id: r.id,
      name: r.name,
      status: r.status,
      passed: counts.passed,
      failed: counts.failed,
      blocked: counts.blocked,
      skipped: counts.skipped,
      executed,
      passRate: rate1(counts.passed, executed),
      byEndpoint,
      failedCases,
    });
  }

  const sum = roundStats.reduce(
    (acc, r) => {
      acc.passed += r.passed;
      acc.failed += r.failed;
      acc.blocked += r.blocked;
      acc.skipped += r.skipped;
      acc.executed += r.executed;
      return acc;
    },
    { passed: 0, failed: 0, blocked: 0, skipped: 0, executed: 0 }
  );

  // 用例规模排除软删用例：否则已删用例会抬高执行率分母。
  const totalCases = await countActiveVersionCases(versionId, asyncDb);

  // 版本汇总报告采用验收口径（各用例 × 端取全部轮次最新结论）；指定单轮报告只对该轮批次负责。
  const versionAcceptance = await computeVersionAcceptance(asyncDb, versionId);
  const acceptance = roundId ? null : versionAcceptance;
  const roundIds = rounds.map((r) => r.id);
  const testedCases = acceptance
    ? acceptance.executed
    : roundIds.length
      ? await countDistinctExecutedCasesByRounds(roundIds, asyncDb)
      : 0;

  // 未执行清单与验收口径同源：以验收口径的已执行集合为准，避免适用端漂移等边界两处口径分叉。
  const executedCaseIds = new Set(versionAcceptance.executedCaseIds);
  const unexecuted = (await listVersionCasesWithModule(versionId, asyncDb))
    .filter((row) => !executedCaseIds.has(Number(row.id)));

  const scenarioCoverage = await scenarioCoverageByProject(version.project_id);
  const totals = acceptance
    ? {
        passed: acceptance.passed,
        failed: acceptance.failed,
        blocked: acceptance.blocked,
        skipped: acceptance.skipped,
        executed: acceptance.executed,
        passRate: acceptance.passRate,
        executeRate: acceptance.executeRate,
      }
    : {
        ...sum,
        passRate: rate1(sum.passed, sum.executed),
        executeRate: rate1(testedCases, totalCases),
      };

  return {
    version,
    round: roundId && rounds[0] ? { id: rounds[0].id, name: rounds[0].name } : null,
    totalCases,
    testedCases,
    rounds: roundStats,
    totals,
    acceptance,
    unexecuted,
    coverage: scenarioCoverage,
    generatedAt: new Date().toLocaleString('sv-SE').replace('T', ' '),
  };
}

/** 按规则生成「结论与建议」条目。 */
function buildConclusions(data: ReportData): string[] {
  const { totals, unexecuted, coverage } = data;
  const pending = totals.skipped + (data.acceptance?.partial || 0);
  const items: string[] = [];
  if (!data.rounds.length) {
    items.push('该版本尚未创建执行轮次，暂无执行数据可供评估，请先在执行工作台发起测试轮次。');
    return items;
  }
  if (totals.executed > 0 && totals.failed === 0 && totals.blocked === 0 && pending === 0) {
    items.push(`已执行用例全部通过（${totals.passed}/${totals.executed}），通过率 ${totals.passRate}%，${passRateLevel(totals.passRate)}，具备准入条件。`);
  } else if (totals.failed > 0) {
    items.push(`遗留失败 ${totals.failed} 条，当前通过率 ${totals.passRate}%，建议定位根因、修复后发起回归验证，再行准入评估。`);
  }
  if (totals.blocked > 0) {
    items.push(`存在 ${totals.blocked} 条阻塞记录，建议确认阻塞原因（环境 / 依赖 / 缺陷）并解除后补测。`);
  }
  if (pending > 0) {
    items.push(`仍有 ${pending} 条用例最新结论为跳过或部分端未执行，建议评估原因并纳入后续轮次，关闭后再行验收。`);
  }
  if (unexecuted.length > 0) {
    items.push(`仍有 ${unexecuted.length} 个用例未执行，建议在本版本内完成覆盖，避免遗漏高风险路径。`);
  }
  if (coverage.total > 0 && coverage.e2e_covered < coverage.total) {
    items.push(`业务场景 E2E 覆盖率 ${coverage.e2e_rate}%（${coverage.e2e_covered}/${coverage.total}），建议为未覆盖场景补充整链 E2E 用例。`);
  }
  if (coverage.total > 0 && coverage.point_covered < coverage.total) {
    items.push(`场景点级覆盖率 ${coverage.point_rate}%（${coverage.point_covered}/${coverage.total}，E2E 不计入），建议为缺口需求点补充点级专项用例。`);
  }
  if (!items.length) {
    items.push('测试数据完整，用例全部通过，场景 E2E 与点级用例均已覆盖，测试充分，建议准入发布。');
  }
  return items;
}

export function renderReportMarkdown(data: ReportData, ai?: ReportAiInsight | null): { name: string; summary: string; content: string } {
  const { version, round, rounds, totals, unexecuted, coverage, generatedAt } = data;
  const name = round ? `${version.name} ${round.name}测试报告` : `${version.name} 版本测试报告`;
  const lines: string[] = [];

  lines.push(`# ${name}`, '');
  lines.push(`> ${round ? `指定轮次报告` : `版本验收报告`}${ai ? ' · AI 智能分析' : ''} · 生成于 ${generatedAt}`, '');

  lines.push('## 报告概况', '');
  lines.push('| 项目 | 内容 |', '| --- | --- |');
  lines.push(`| 关联版本 | ${escCell(version.name)}${version.code ? `（${escCell(version.code)}）` : ''} |`);
  lines.push(`| 版本负责人 | ${escCell(version.owner || '-')} |`);
  lines.push(`| 统计范围 | ${round ? `轮次「${escCell(round.name)}」` : `全部轮次（${rounds.length} 轮，版本验收口径）`} |`);
  lines.push(`| 用例总数 | ${data.totalCases} |`);
  lines.push(`| 已执行用例${round ? '（该轮）' : '（版本累计）'} | ${data.testedCases} |`);
  lines.push(`| 生成时间 | ${generatedAt} |`);
  lines.push('');

  lines.push('## 执行概览', '');
  lines.push(`| 通过 | 失败 | 阻塞 | 跳过 | ${round ? '已执行记录' : '已执行用例'} | 通过率 | 用例执行率 |`);
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  lines.push(
    `| ${totals.passed} | ${totals.failed} | ${totals.blocked} | ${totals.skipped} | ${totals.executed} | ${totals.passRate}% | ${data.totalCases ? `${data.totals.executeRate}%（${data.testedCases}/${data.totalCases}）` : '-'} |`
  );
  lines.push('');
  lines.push(
    round
      ? '> 说明：本报告仅统计所选轮次，单轮通常是回归/补测批次，范围可能是版本用例集的子集，不代表版本验收结论。'
      : '> 说明：验收口径为版本全部轮次、每条用例在各适用端的最新一次有效执行结果；多端用例任一端未通过即不计通过，跳过与部分端未执行单独列示。',
    ''
  );

  if (ai?.assessment) {
    lines.push('## 综合评估', '', ai.assessment, '');
  }

  if (rounds.length) {
    lines.push('## 轮次明细', '');
    lines.push('| 轮次 | 状态 | 通过 | 失败 | 阻塞 | 跳过 | 已执行记录 | 通过率 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const r of rounds) {
      lines.push(
        `| ${escCell(r.name)} | ${ROUND_STATUS_LABEL[r.status] || r.status} | ${r.passed} | ${r.failed} | ${r.blocked} | ${r.skipped} | ${r.executed} | ${r.passRate}% |`
      );
    }
    lines.push('');
    lines.push('> 轮次口径：每行只统计该轮执行记录（含同一用例多端与多次执行），反映批次过程，不作为版本验收结论。', '');

    const endpointRows = rounds.flatMap((r) => r.byEndpoint.map((b) => ({ round: r.name, ...b })));
    if (endpointRows.length) {
      lines.push('## 按端统计', '');
      lines.push('| 轮次 | 端 | 通过 | 失败 | 已执行 | 通过率 |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const b of endpointRows) {
        const rate = rate1(b.passed, b.executed);
        lines.push(`| ${escCell(b.round)} | ${escCell(b.endpoint)} | ${b.passed} | ${b.failed} | ${b.executed} | ${rate}% |`);
      }
      lines.push('');
    }
  }

  const failedAll = rounds.flatMap((r) => r.failedCases);
  lines.push(round ? `## 失败用例明细（${failedAll.length}）` : `## 失败记录明细（执行过程，${failedAll.length}）`, '');
  if (!failedAll.length) {
    lines.push(round ? '无失败用例。' : '执行过程中未产生失败记录。', '');
  } else {
    if (!round) {
      lines.push(`> 下表按（轮次 × 用例 × 端）去重，含后续轮次已回归通过的记录；按最新执行结论仍未通过 ${data.acceptance?.failed || 0} 条，以验收结论为准。`, '');
    }
    lines.push('| 轮次 | 用例 | 端 | 执行人 | 执行时间 | 缺陷 | 备注 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const f of failedAll) {
      const defect = f.defectNo ? escCell(f.defectNo) : f.defectUrl ? `[外链](${escCell(f.defectUrl)})` : '—';
      lines.push(
        `| ${escCell(f.roundName)} | ${escCell(f.title)} | ${escCell(f.endpointName || '不分端')} | ${escCell(f.executor || '-')} | ${escCell((f.executedAt || '').slice(0, 16))} | ${defect} | ${escCell(f.note || '')} |`
      );
    }
    lines.push('');
  }

  lines.push(`## 未执行用例（${unexecuted.length}）`, '');
  if (!unexecuted.length) {
    lines.push('版本用例集内全部用例均已执行。', '');
  } else {
    lines.push('| 优先级 | 用例 | 模块 |');
    lines.push('| --- | --- | --- |');
    for (const c of unexecuted.slice(0, 20)) {
      lines.push(`| ${escCell(c.priority)} | ${escCell(c.title)} | ${escCell(c.module_name || '未分类')} |`);
    }
    lines.push('');
    if (unexecuted.length > 20) lines.push(`> 其余 ${unexecuted.length - 20} 个未执行用例请到系统中查看。`, '');
  }

  lines.push('## 业务场景覆盖', '');
  if (!coverage.total) {
    lines.push('该项目暂无业务场景数据，覆盖率不可计算。', '');
  } else {
    lines.push(
      `- 场景总数：${coverage.total}`,
      `- E2E 覆盖：${coverage.e2e_covered}（${coverage.e2e_rate}%）`,
      `- 点级覆盖：${coverage.point_covered}（${coverage.point_rate}%，E2E 不计入）`,
      '',
      '> E2E 覆盖 = 至少一条用例串起场景全链路；点级覆盖 = 场景关联的每个需求点都有点级专项用例（E2E 不计入），二者不可互相替代。',
      '',
      '| 场景 | 类型 | 需求文档 | E2E | 点级 |',
      '| --- | --- | --- | --- | --- |'
    );
    for (const s of coverage.scenarios) {
      const e2e = s.e2e_covered ? `已覆盖（${s.e2e_case_count} 条）` : '未覆盖';
      const point = s.linked_count
        ? s.point_covered
          ? `已覆盖（${s.covered_point_count}/${s.linked_count}）`
          : `未覆盖（${s.covered_point_count}/${s.linked_count}）`
        : '未挂需求点';
      lines.push(`| ${escCell(s.name)} | ${escCell(SCENARIO_KIND_LABELS[s.kind] || s.kind)} | ${escCell(s.requirement_name)} | ${e2e} | ${point} |`);
    }
    lines.push('');
  }

  lines.push('## 结论与建议', '');
  const conclusionItems = ai?.conclusions?.length ? ai.conclusions : buildConclusions(data);
  for (const item of conclusionItems) lines.push(`- ${item}`);
  lines.push('');
  lines.push('---', '');
  lines.push('*本报告由测试管理系统基于执行数据自动生成。*', '');

  const fallbackSummary = rounds.length
    ? `${data.acceptance ? '版本验收口径' : '单轮口径'} · 共 ${rounds.length} 轮 · 通过率 ${totals.passRate}% · 执行率 ${data.totals.executeRate}% · 遗留失败 ${totals.failed} · 场景 E2E 覆盖 ${coverage.total ? `${coverage.e2e_rate}%` : '—'}`
    : '该版本暂无执行轮次数据';

  return { name, summary: ai?.summary?.trim() || fallbackSummary, content: lines.join('\n') };
}
