import { gatherReportData, type EndpointRow, type ReportData, type RoundBlock } from './reportDocxData.js';
import { createHelpers, endpointViews, type DocChild, type Helpers } from './reportDocxHelpers.js';
import { coverChildren, docControlChildren, overviewChildren, summaryChildren } from './reportDocxFront.js';
import * as S from './reportDocxStyle.js';
const { DEFECT_STATUS_LABEL, SEVERITY_LABEL, PRIORITY_ORDER, BODY_FONT, BODY_SIZE, SMALL_SIZE, LINE_150, FIRST_LINE_INDENT, H1_RUN, H1_SPACING, H1_BORDER, H2_RUN, H2_SPACING, GRID_COLOR, fmt, ratio, trunc } = S;
export { gatherReportData, type ReportDocxData } from './reportDocxData.js';

/** 按正式验收报告版式生成 Word 测试报告（封面信息表 / 文档控制 / 目录 / 执行摘要 / 七章正文 / 附录）。 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  PageNumber,
  Packer,
  Paragraph,
  TextRun,
  } from 'docx';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import type { ReportAiInsight } from './reportGenerator.js';

/** 与 web/src/features/defects/types.ts 的 STATUS_LABEL / SEVERITY_LABEL 保持一致。 */
function executionOverviewChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { totalCases, byModule, byPriority, blocks, overall, acceptance } = data;
  const children: DocChild[] = [helpers.h1('2　测试执行概况')];

  children.push(helpers.h2('2.1　用例资产总览'));
  children.push(
    helpers.body(
      `本次统计版本用例资产 ${fmt(totalCases)} 条。按一级模块分布（模块归并口径，与被测端维度互不交叉），用例最多的模块为${byModule.length ? `${byModule[0].name}（${fmt(byModule[0].count)} 条）` : '暂无数据'}。分布如下：`
    )
  );
  if (ai?.asset?.trim()) children.push(helpers.body(ai.asset.trim()));
  children.push(helpers.caption('用例资产分布（按一级模块）'));
  const topModules = byModule.slice(0, 8);
  const restCount = byModule.slice(8).reduce((sum, item) => sum + item.count, 0);
  const moduleRows = topModules.map((item) => [item.name, fmt(item.count), `${ratio(item.count, totalCases)}%`]);
  if (restCount > 0) moduleRows.push([`其他 ${byModule.length - topModules.length} 个模块`, fmt(restCount), `${ratio(restCount, totalCases)}%`]);
  moduleRows.push(['合计', fmt(totalCases), '100%']);
  children.push(helpers.table(['一级模块', '用例数', '占比'], [58, 21, 21], moduleRows, { leftCols: [0] }));
  children.push(helpers.sourceNote('用例库（版本关联用例，按一级模块归并）'));

  children.push(helpers.h2('2.2　用例优先级分布'));
  const priorityRows = PRIORITY_ORDER.map((priority) => [priority, fmt(byPriority[priority] || 0), `${ratio(byPriority[priority] || 0, totalCases)}%`]);
  priorityRows.push(['合计', fmt(totalCases), '100%']);
  children.push(
    helpers.body(
      `版本用例按优先级分布：${PRIORITY_ORDER.map((p) => `${p} ${fmt(byPriority[p] || 0)} 条`).join('、')}。P0/P1 用例合计 ${fmt((byPriority.P0 || 0) + (byPriority.P1 || 0))} 条，是版本质量门禁的核心执行对象。`
    )
  );
  children.push(helpers.caption('用例优先级分布'));
  children.push(helpers.table(['优先级', '用例数', '占比'], [40, 30, 30], priorityRows));
  children.push(helpers.sourceNote('用例库（版本关联用例优先级）'));

  children.push(helpers.h2('2.3　测试结果总览'));
  children.push(
    helpers.body(
      blocks.length
        ? `本版本累计执行 ${blocks.length} 轮，累计登记执行记录 ${fmt(overall.executed)} 条。各轮次执行结果如下（轮次口径，仅反映该轮批次范围）：`
        : '本版本暂无执行记录，测试结果总览为空。'
    )
  );
  children.push(helpers.caption('各轮次测试结果总览'));
  const resultRows = blocks.map((block) => [
    block.round.name,
    fmt(block.stats.passed),
    fmt(block.stats.failed),
    fmt(block.stats.blocked),
    fmt(block.stats.skipped),
    fmt(block.stats.executed),
    `${block.stats.pass_rate}%`,
  ]);
  children.push(helpers.table(['轮次', '通过', '失败', '阻塞', '跳过', '已执行', '通过率'], [22, 13, 13, 13, 13, 13, 13], resultRows));
  children.push(helpers.sourceNote('执行记录（按轮次统计；后续轮次通常只回归上一轮未通过用例，单轮范围不代表版本验收结论）'));
  children.push(
    helpers.body(
      acceptance.executed
        ? `按版本验收口径（各用例 × 适用端取全部轮次的最新结果）汇总：版本用例 ${fmt(totalCases)} 条，已执行 ${fmt(acceptance.executed)} 条（执行率 ${acceptance.executeRate}%），通过 ${fmt(acceptance.passed)} 条、失败 ${fmt(acceptance.failed)} 条、阻塞 ${fmt(acceptance.blocked)} 条、跳过 ${fmt(acceptance.skipped)} 条${acceptance.partial ? `、部分端未执行 ${fmt(acceptance.partial)} 条` : ''}、未执行 ${fmt(acceptance.unexecuted)} 条，验收通过率 ${acceptance.passRate}%。`
        : `版本用例 ${fmt(totalCases)} 条，尚未产生有效执行记录。`,
      { before: 120 }
    )
  );
  if (ai?.result?.trim()) children.push(helpers.body(ai.result.trim(), { before: 120 }));
  return children;
}

function endpointChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { blocks, acceptance } = data;
  const children: DocChild[] = [helpers.h1('3　分端测试结果')];
  children.push(
    helpers.body('本章按被测端汇总版本累计验收结果，并保留各轮次执行过程。验收汇总按当前适用端归属，历史记录未登记端且用例仅有唯一适用端的已归入对应端；各轮次表按执行记录的登记端统计，未登记端的记录计入「不分端」，因此轮次执行记录数可能大于该端适用用例数。')
  );

  for (const [index, view] of endpointViews(data).entries()) {
    children.push(helpers.h2(`3.${index + 1}　${view.endpoint}`));
    const endpointRate = view.cases ? Math.min(100, ratio(view.executed, view.cases)) : 0;
    if (!view.executed) {
      children.push(helpers.body(`该端适用用例 ${fmt(view.cases)} 条，尚未产生有效执行记录，建议在后续轮次纳入执行。`));
      const narrative = ai?.endpoints?.[view.endpoint]?.trim();
      if (narrative) children.push(helpers.body(narrative));
      continue;
    }
    children.push(
      helpers.body(
        `该端适用用例 ${fmt(view.cases)} 条，累计已执行 ${fmt(view.executed)} 条（执行率 ${endpointRate}%）：通过 ${fmt(view.passed)}、失败 ${fmt(view.failed)}、阻塞 ${fmt(view.blocked)}、跳过 ${fmt(view.skipped)}，验收通过率 ${view.passRate}%。`
      )
    );
    const failures = acceptance.failedInstances.filter((record) => (record.endpoint || '不分端') === view.endpoint);
    if (failures.length) {
      const titles = failures.slice(0, 6).map((record) => `${trunc(record.title, 40)}${record.defectNo ? `（${record.defectNo}）` : ''}`);
      children.push(
        helpers.body(`按最新结论仍未通过的失败用例 ${fmt(failures.length)} 条，主要包括：${titles.join('；')}${failures.length > titles.length ? ` 等 ${fmt(failures.length)} 条` : ''}。`)
      );
    }
    const narrative = ai?.endpoints?.[view.endpoint]?.trim();
    if (narrative) children.push(helpers.body(narrative));
    const roundRows = blocks
      .map((block) => ({ block, row: block.byEndpoint.find((item) => item.endpoint === view.endpoint) }))
      .filter((item) => item.row) as Array<{ block: RoundBlock; row: EndpointRow }>;
    if (roundRows.length) {
      children.push(helpers.caption(`${view.endpoint}　各轮次执行结果`));
      children.push(
        helpers.table(
          ['轮次', '通过', '失败', '阻塞', '跳过', '已执行', '通过率'],
          [22, 13, 13, 13, 13, 13, 13],
          roundRows.map((item) => [
            item.block.round.name,
            fmt(item.row.passed),
            fmt(item.row.failed),
            fmt(item.row.blocked),
            fmt(item.row.skipped),
            fmt(item.row.executed),
            `${item.row.pass_rate}%`,
          ])
        )
      );
      children.push(helpers.sourceNote('执行记录（按轮次统计，仅反映该轮批次范围）'));
    }
  }
  return children;
}

function defectChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { defectByStatus, defectBySeverity, defectTotal, openDefects, openDefectTotal, failedRecords, linkedDefectNos, acceptance } = data;
  const children: DocChild[] = [helpers.h1('4　缺陷分析与修复验证')];
  const statusOf = (status: string) => defectByStatus.find((row) => row.k === status)?.n || 0;
  const closedCount = statusOf('closed');
  const fixedCount = statusOf('resolved') + closedCount;
  const pendingVerify = statusOf('pending_verification');
  const deferred = statusOf('deferred');
  const inProgress = Math.max(
    0,
    openDefectTotal - (statusOf('resolved') + pendingVerify + deferred)
  );

  children.push(helpers.h2('4.1　缺陷总体统计'));
  children.push(
    helpers.body(
      `项目缺陷库累计登记缺陷 ${fmt(defectTotal)} 个：已关闭 ${fmt(closedCount)} 个，未闭环 ${fmt(openDefectTotal)} 个（其中已解决待验证 ${fmt(statusOf('resolved') + pendingVerify)} 个、处理中及待确认 ${fmt(inProgress)} 个、延期处理 ${fmt(deferred)} 个）。` +
        `本报告登记的失败用例关联缺陷 ${fmt(linkedDefectNos.length)} 个${linkedDefectNos.length ? `（${linkedDefectNos.join('、')}）` : ''}。`
    )
  );
  children.push(helpers.caption('缺陷状态分布'));
  children.push(
    helpers.table(
      ['状态', '数量', '占比'],
      [50, 25, 25],
      Object.keys(DEFECT_STATUS_LABEL)
        .filter((status) => statusOf(status) > 0)
        .map((status) => [DEFECT_STATUS_LABEL[status], fmt(statusOf(status)), `${ratio(statusOf(status), defectTotal)}%`])
        .concat([['合计', fmt(defectTotal), '100%']]),
      { leftCols: [0] }
    )
  );
  children.push(helpers.caption('缺陷严重级别分布'));
  children.push(
    helpers.table(
      ['严重级别', '数量', '占比'],
      [50, 25, 25],
      Object.keys(SEVERITY_LABEL)
        .filter((severity) => (defectBySeverity.find((row) => row.k === severity)?.n || 0) > 0)
        .map((severity) => {
          const count = defectBySeverity.find((row) => row.k === severity)?.n || 0;
          return [SEVERITY_LABEL[severity], fmt(count), `${ratio(count, defectTotal)}%`];
        })
        .concat([['合计', fmt(defectTotal), '100%']]),
      { leftCols: [0] }
    )
  );
  if (!defectTotal) children.push(helpers.body('项目缺陷库暂无登记缺陷。'));
  children.push(helpers.sourceNote('缺陷库（项目维度）与执行记录缺陷关联'));
  if (ai?.defects?.trim()) children.push(helpers.body(ai.defects.trim(), { before: 120 }));

  children.push(helpers.h2('4.2　缺陷修复验证情况'));
  const closedLinked = failedRecords.filter((record) => record.defect_status === 'closed' || record.defect_status === 'resolved').length;
  children.push(
    helpers.body(
      `缺陷修复与验证：已提交修复（已解决或已关闭）${fmt(fixedCount)} 个，其中已关闭 ${fmt(closedCount)} 个；待验证 ${fmt(pendingVerify)} 个；延期处理 ${fmt(deferred)} 个。` +
        (failedRecords.length
          ? `执行过程中产生失败记录 ${fmt(failedRecords.length)} 条（按轮次 × 用例 × 端去重），按版本最新结论仍失败 ${fmt(acceptance.failed)} 条；关联缺陷 ${fmt(linkedDefectNos.length)} 个，其中缺陷已闭环的 ${fmt(closedLinked)} 条，其余需完成修复后回归验证。`
          : '当前无失败用例记录。')
    )
  );

  children.push(helpers.h2('4.3　未闭环缺陷清单'));
  if (openDefectTotal) {
    children.push(
      helpers.body(`未闭环缺陷共 ${fmt(openDefectTotal)} 个，清单如下（按更新时间倒序，最多列示 50 条）：`)
    );
    children.push(helpers.caption('未闭环缺陷清单'));
    children.push(
      helpers.table(
        ['缺陷编号', '缺陷标题', '级别', '状态', '创建时间'],
        [16, 40, 10, 14, 20],
        openDefects.map((defect) => [
          defect.defect_no,
          trunc(defect.title, 50),
          SEVERITY_LABEL[defect.severity] || defect.severity,
          DEFECT_STATUS_LABEL[defect.status] || defect.status,
          String(defect.created_at || '').slice(0, 16),
        ]),
        { leftCols: [0, 1], size: 18 }
      )
    );
  } else {
    children.push(helpers.body('当前无未闭环缺陷。'));
  }
  return children;
}

function riskChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { unexecuted, blocks, openDefectTotal, criticalOpenTotal, acceptance } = data;
  // P0 失败按用例去重：同一用例多端失败只算一条阻断项。
  const p0Failed = new Set(acceptance.failedInstances.filter((record) => record.priority === 'P0').map((record) => record.caseId)).size;
  const p0Unexecuted = unexecuted.filter((item) => item.priority === 'P0').length;
  const pending = acceptance.skipped + acceptance.partial;
  const children: DocChild[] = [helpers.h1('5　遗留问题与风险')];

  children.push(helpers.h2('5.1　遗留问题清单'));
  const rows: string[][] = [];
  if (acceptance.unexecuted) rows.push(['未执行用例', `${fmt(acceptance.unexecuted)} 条`, `版本内尚未产生执行结论，含 P0 用例 ${fmt(p0Unexecuted)} 条`, '安排补测并回填结果']);
  if (acceptance.failed) rows.push(['失败用例', `${fmt(acceptance.failed)} 条`, `按各用例最新执行结论仍未通过${p0Failed ? `，含 P0 用例 ${fmt(p0Failed)} 条` : ''}`, '修复后回归验证']);
  if (acceptance.blocked) rows.push(['阻塞用例', `${fmt(acceptance.blocked)} 条`, '最新执行结论为阻塞，因环境或数据依赖未完成执行', '排除阻塞后补测']);
  if (acceptance.skipped) rows.push(['跳过用例', `${fmt(acceptance.skipped)} 条`, '最新执行结论为跳过，尚未取得验证结果', '评估原因后纳入后续轮次']);
  if (acceptance.partial) rows.push(['部分端未执行', `${fmt(acceptance.partial)} 条`, '多端用例仅部分适用端产生执行结论', '补齐其余适用端执行']);
  if (openDefectTotal) rows.push(['未闭环缺陷', `${fmt(openDefectTotal)} 个`, `处于开放或待验证状态${criticalOpenTotal ? `，含严重及以上 ${fmt(criticalOpenTotal)} 个` : ''}`, '跟踪修复与验证闭环']);
  children.push(
    helpers.body(
      rows.length ? '版本遗留事项如下，需在发布评审与后续轮次中持续跟踪并闭环：' : '当前无遗留问题，版本执行结果完整。'
    )
  );
  if (rows.length) {
    children.push(helpers.caption('遗留问题清单'));
    children.push(helpers.table(['类别', '数量', '说明', '建议处理'], [16, 12, 46, 26], rows, { leftCols: [0, 2, 3], size: 18 }));
    children.push(helpers.sourceNote('执行记录（版本全部轮次最新结论）、缺陷库（生成时点）'));
  }

  children.push(helpers.h2('5.2　风险提示'));
  const risks: string[] = [];
  if (criticalOpenTotal) risks.push(`${criticalOpenTotal} 个严重及以上级别缺陷尚未闭环，建议在发布前评估其对核心流程的影响面并明确处理结论`);
  if (p0Failed) risks.push(`按最新执行结论仍有 ${fmt(p0Failed)} 条 P0 用例未通过，属发布阻断级问题，需优先修复并回归`);
  if (p0Unexecuted) risks.push(`${p0Unexecuted} 条 P0 用例尚未执行，直接影响版本质量门禁结论`);
  if (acceptance.blocked) risks.push(`${fmt(acceptance.blocked)} 条用例最新结论为阻塞，阻塞原因需在补测前排除`);
  if (pending) risks.push(`${fmt(pending)} 条用例最新结论为跳过或部分端未执行，验收范围尚未完全闭环，需在发布评审中说明处置结论`);
  if (blocks.length > 1 && acceptance.failed + acceptance.blocked + pending > 0) {
    risks.push(`版本共执行 ${fmt(blocks.length)} 轮，验收结论按各用例最新执行结果汇总；历史轮次未通过且后续轮次未复核的用例仍计入未通过，需逐条回归关闭`);
  }
  children.push(
    helpers.body(
      risks.length
        ? `风险提示：${risks.map((text, index) => `（${index + 1}）${text}`).join('')}。`
        : '风险提示：当前无重大质量风险项，建议保持常规回归节奏。'
    )
  );
  if (ai?.risks?.trim()) children.push(helpers.body(ai.risks.trim()));
  return children;
}

function conclusionChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { project, version, acceptance: stats, unexecuted, openDefectTotal } = data;
  const pending = stats.skipped + stats.partial;
  const verdict = (ok: boolean, partial = false) => (ok ? '达成' : partial ? '基本达成' : '未达成');
  const rows: string[][] = [
    ['用例执行率', '版本用例 100% 产生执行结论', `${stats.executeRate}%（已执行 ${fmt(stats.executed)}/${fmt(stats.totalCases)}，未执行 ${fmt(stats.unexecuted)} 条）`, verdict(stats.executeRate >= 100, stats.executeRate >= 80)],
    ['用例通过率', '≥ 95%', `${stats.passRate}%（通过 ${fmt(stats.passed)}/${fmt(stats.executed)}）`, verdict(stats.passRate >= 95, stats.passRate >= 80)],
    ['失败用例处理', '失败用例全部修复或确认处理', `${fmt(stats.failed)} 条`, verdict(stats.failed === 0)],
    ['阻塞用例清零', '无阻塞用例', `${fmt(stats.blocked)} 条`, verdict(stats.blocked === 0)],
    ['跳过/部分端未执行', '无跳过或部分端未执行用例', `${fmt(pending)} 条`, verdict(pending === 0)],
    ['缺陷闭环', '无未闭环缺陷', `${fmt(openDefectTotal)} 个`, verdict(openDefectTotal === 0)],
  ];
  const children: DocChild[] = [helpers.h1('6　质量评估与结论')];
  children.push(helpers.h2('6.1　版本质量评估'));
  children.push(helpers.body('按版本发布质量要求，对版本验收口径（各用例 × 适用端的全部轮次最新结论）评估如下：'));
  children.push(helpers.caption('版本质量评估'));
  children.push(helpers.table(['评估项', '参考要求', '实际结果', '达成情况'], [20, 28, 32, 20], rows, { leftCols: [0, 1, 2] }));
  if (ai?.assessment?.trim()) children.push(helpers.body(ai.assessment.trim(), { before: 120 }));

  children.push(helpers.h2('6.2　总体结论'));
  const subject = `${project?.name || ''}${version.name}`;
  const conclusion = !stats.executed
    ? `${subject}尚未产生有效执行记录，暂不具备发布评估条件。`
    : stats.failed === 0 && stats.blocked === 0 && stats.passRate >= 95
      ? pending > 0
        ? `综合评估，${subject}的测试结论为：测试通过。版本用例 ${fmt(stats.totalCases)} 条，已执行 ${fmt(stats.executed)} 条（执行率 ${stats.executeRate}%），各用例最新结论通过 ${fmt(stats.passed)} 条、验收通过率 ${stats.passRate}%，无失败与阻塞；另有 ${fmt(pending)} 条跳过或部分端未执行的用例，需在发布评审中确认处置。`
        : `综合评估，${subject}的测试结论为：测试通过。版本用例 ${fmt(stats.totalCases)} 条，已执行 ${fmt(stats.executed)} 条（执行率 ${stats.executeRate}%），各用例最新结论全部通过，验收通过率 ${stats.passRate}%，满足版本发布准入条件。`
      : stats.passRate >= 80
        ? stats.failed + stats.blocked > 0
          ? `综合评估，${subject}的测试结论为：基本达到验收目标。版本用例 ${fmt(stats.totalCases)} 条，已执行 ${fmt(stats.executed)} 条（执行率 ${stats.executeRate}%），验收通过率 ${stats.passRate}%，存在失败 ${fmt(stats.failed)} 条、阻塞 ${fmt(stats.blocked)} 条、未闭环缺陷 ${fmt(openDefectTotal)} 个，完成修复回归与补测后建议发布。`
          : `综合评估，${subject}的测试结论为：基本达到验收目标。版本用例 ${fmt(stats.totalCases)} 条，已执行 ${fmt(stats.executed)} 条（执行率 ${stats.executeRate}%），失败与阻塞已清零，但仍有 ${fmt(pending)} 条跳过或部分端未执行用例，补齐验证后建议发布。`
        : `综合评估，${subject}的测试结论为：未达验收目标。版本用例 ${fmt(stats.totalCases)} 条，已执行 ${fmt(stats.executed)} 条（执行率 ${stats.executeRate}%），验收通过率 ${stats.passRate}%，低于验收要求，暂不建议发布，需完成缺陷修复、阻塞排除与补充测试。`;
  children.push(helpers.body(ai?.conclusion?.trim() || `${conclusion}以上结论按版本全部轮次、每条用例各适用端的最新执行结果汇总，可结合第 2 章轮次明细复核执行过程。`));
  children.push(
    helpers.body(
      `遗留事项（未执行用例 ${fmt(unexecuted.length)} 条、未闭环缺陷 ${fmt(openDefectTotal)} 个）已在第 5 章列明，建议在发布评审记录中建立跟踪，确保全部闭环后再进入下一阶段。`
    )
  );
  return children;
}

function suggestionChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { unexecuted, openDefectTotal, coverage, blocks, acceptance } = data;
  const suggestions: string[] = ai?.conclusions?.length
    ? ai.conclusions.map((text) => text.trim()).filter(Boolean)
    : [];
  if (!suggestions.length) {
    if (acceptance.failed) suggestions.push(`修复 ${fmt(acceptance.failed)} 条未通过用例关联的缺陷并完成回归验证，重点覆盖 P0/P1 用例`);
    if (acceptance.blocked) suggestions.push(`排查 ${fmt(acceptance.blocked)} 条阻塞用例的环境与数据依赖，排除后补测并回填结果`);
    if (acceptance.skipped + acceptance.partial) suggestions.push(`复核 ${fmt(acceptance.skipped + acceptance.partial)} 条跳过或部分端未执行用例，明确原因并纳入后续轮次`);
    if (unexecuted.length) suggestions.push(`安排 ${fmt(unexecuted.length)} 条未执行用例的补测，优先处理 P0/P1 用例`);
    if (openDefectTotal) suggestions.push(`跟踪 ${fmt(openDefectTotal)} 个未闭环缺陷的修复与验证，明确版本归属`);
    if (coverage.total > 0 && coverage.e2e_rate < 100) {
      suggestions.push(`业务场景 E2E 覆盖率 ${coverage.e2e_rate}%（${fmt(coverage.e2e_covered)}/${fmt(coverage.total)}），建议为未覆盖场景补充整链 E2E 用例`);
    }
    if (coverage.total > 0 && coverage.point_rate < 100) {
      suggestions.push(`场景点级覆盖率 ${coverage.point_rate}%（${fmt(coverage.point_covered)}/${fmt(coverage.total)}，E2E 不计入），建议为缺口需求点补充点级专项用例`);
    }
    if (blocks.length > 1) suggestions.push('后续回归轮次建议覆盖全部未通过用例，关闭轮次前按版本累计口径复核验收结论');
    suggestions.push('将本报告与执行记录、缺陷单一并归档，作为下一版本验收的基线与复用模板');
  }
  const children: DocChild[] = [helpers.h1('7　建议与后续工作')];
  children.push(helpers.body('基于本次测试结果，建议如下：'));
  suggestions.forEach((text, index) => children.push(helpers.body(`（${index + 1}）${text}。`)));
  return children;
}

function appendixChildren(data: ReportData, helpers: Helpers): DocChild[] {
  const { totalCases, overall, failedRecords, requirementCount, requirementPointCount, coverage, blocks, defectTotal, acceptance } = data;
  const children: DocChild[] = [helpers.h1('附录 A　统计指标与口径说明', true)];
  const items = [
    `用例总数：版本关联用例数（version_cases），排除已删除用例，共 ${fmt(totalCases)} 条。`,
    `执行记录：执行结果以 exec_records 为准；已执行 = 通过 + 失败 + 阻塞 + 跳过，「未执行」结果记录不计入执行数。版本共执行 ${fmt(blocks.length)} 轮，累计登记执行记录 ${fmt(overall.executed)} 条；无轮次归属的补录结果同样计入版本执行事实。`,
    '验收口径（核心）：每条用例的每个适用端取版本全部轮次中最后一次有效执行结果（通过 / 失败 / 阻塞 / 跳过），再按用例汇总；多端用例任一端未通过即该用例不计通过。执行摘要、质量评估与总体结论均采用此口径，单轮结果不作为验收结论。',
    `用例状态：失败 > 阻塞 > 跳过 > 部分端未执行 > 通过；当前通过 ${fmt(acceptance.passed)} 条、失败 ${fmt(acceptance.failed)} 条、阻塞 ${fmt(acceptance.blocked)} 条、跳过 ${fmt(acceptance.skipped)} 条、部分端未执行 ${fmt(acceptance.partial)} 条、未执行 ${fmt(acceptance.unexecuted)} 条。`,
    `通过率与执行率：验收通过率 = 通过用例数 / 已执行用例数（${acceptance.passRate}%）；执行率 = 已执行用例数 / 版本用例总数（${acceptance.executeRate}%）；均保留一位小数。`,
    '轮次口径：单轮通过率 = 该轮通过记录数 / 该轮已执行记录数，含同一用例多端与多次执行；后续轮次通常只回归上一轮未通过用例，单轮范围是版本用例集的子集，不用作验收结论，仅用于复核执行过程。',
    '分端口径：按执行记录登记的被测端归属；历史记录未登记端的，若用例仅有唯一适用端则归入该端，否则只计入版本合计；用例适用端为多选，适用用例数按去重用例计数。',
    `缺陷口径：缺陷统计为项目维度（defects）；失败用例与缺陷的关联取自执行记录的缺陷关联字段；执行过程失败记录 ${fmt(failedRecords.length)} 条（按轮次 × 用例 × 端去重），其中按最新结论仍未通过 ${fmt(acceptance.failed)} 条。`,
    requirementCount > 0
      ? coverage.total > 0
        ? `需求与场景口径：需求文档 ${fmt(requirementCount)} 份、需求点 ${fmt(requirementPointCount)} 个；业务场景 ${fmt(coverage.total)} 个，E2E 覆盖 ${coverage.e2e_rate}%（${fmt(coverage.e2e_covered)}/${fmt(coverage.total)}），点级覆盖 ${coverage.point_rate}%（${fmt(coverage.point_covered)}/${fmt(coverage.total)}，E2E 不计入）。E2E 覆盖指至少一条用例串起场景全链路；点级覆盖指场景关联的每个需求点都有点级专项用例，二者不可互相替代。`
        : `需求与场景口径：需求文档 ${fmt(requirementCount)} 份、需求点 ${fmt(requirementPointCount)} 个；尚未梳理业务场景，覆盖率不可计算（不记为 0%）。`
      : '需求与场景口径：当前项目未录入需求文档，测试依据以版本用例集为准。',
    `数据时点：${data.generatedAt}；累计执行记录 ${fmt(overall.executed)} 条（跨轮），缺陷库 ${fmt(defectTotal)} 个。`,
  ];
  items.forEach((text, index) => children.push(helpers.body(`${index + 1}. ${text}`)));

  children.push(helpers.h1('附录 B　资料来源清单'));
  children.push(helpers.body('本报告数据来源如下，均可通过测试管理系统在线复核：'));
  children.push(helpers.caption('资料来源清单'));
  children.push(
    helpers.table(
      ['编号', '资料名称', '本报告用途', '使用说明'],
      [8, 32, 32, 28],
      [
        ['A1', '用例库（cases / version_cases）', '用例资产、优先级与适用端', `版本关联用例 ${fmt(totalCases)} 条`],
        ['A2', '执行记录（exec_records）', '执行结果、通过率与分端统计', `累计执行记录 ${fmt(overall.executed)} 条`],
        ['A3', '缺陷库（defects）', '缺陷统计与闭环评估', `项目缺陷 ${fmt(defectTotal)} 个`],
        ['A4', '需求与业务场景', '测试依据与覆盖率',
          requirementCount > 0
            ? coverage.total > 0
              ? `需求 ${fmt(requirementCount)} 份、场景 ${fmt(coverage.total)} 个（E2E ${coverage.e2e_rate}%，点级 ${coverage.point_rate}%）`
              : `需求 ${fmt(requirementCount)} 份、场景未梳理`
            : '未录入需求'],
        ['A5', '统计页（/stats/version/:id）', '执行过程数据视图（轮次口径）', `共 ${fmt(blocks.length)} 轮、累计执行记录 ${fmt(overall.executed)} 条`],
      ],
      { leftCols: [1, 2, 3], size: 18 }
    )
  );

  children.push(helpers.h1('附录 C　失败记录明细表'));
  // 按轮次汇总失败记录数：附录必须覆盖全部轮次，避免全局截断时只看到靠前轮次。
  const failedRecordsByRound = new Map<number, typeof failedRecords>();
  for (const record of failedRecords) {
    const roundId = Number(record.round_id);
    const records = failedRecordsByRound.get(roundId);
    if (records) records.push(record);
    else failedRecordsByRound.set(roundId, [record]);
  }
  const failureGroups = blocks
    .map((block) => ({
      roundName: block.round.name,
      records: failedRecordsByRound.get(Number(block.round.id)) || [],
    }))
    .filter((group) => group.records.length > 0);
  const failureDistribution = failureGroups.map((group) => `${group.roundName} ${fmt(group.records.length)} 条`).join('、');
  children.push(
    helpers.body(
      failedRecords.length
        ? `执行过程中产生的失败记录（按轮次 × 用例 × 被测端去重）共 ${fmt(failedRecords.length)} 条：${failureDistribution || '无轮次归属记录'}。下表按轮次顺序列示全部记录（轮次内按执行时间倒序）；其中按最新结论仍未通过 ${fmt(acceptance.failed)} 条，其余记录的最新结论已不是失败。`
        : '当前无失败用例记录。'
    )
  );
  if (failedRecords.length) {
    children.push(helpers.caption(`失败用例明细（全部 ${fmt(failedRecords.length)} 条，含缺陷关联与验证结果）`));
    children.push(
      helpers.table(
        ['轮次', '被测端', '优先级', '用例标题', '执行人', '执行时间', '缺陷编号', '备注'],
        [9, 10, 7, 26, 8, 12, 11, 17],
        failedRecords.map((record) => [
          record.round_name,
          record.endpoint_name || '不分端',
          record.priority || '—',
          trunc(record.title, 46),
          record.executor || '—',
          String(record.executed_at || '').slice(0, 16),
          record.defect_no || (record.defect_url ? '外链' : '—'),
          trunc(record.note, 40) || '—',
        ]),
        { leftCols: [3, 7], size: 18 }
      )
    );
    children.push(helpers.sourceNote('执行记录（result=failed）与缺陷关联字段'));
  }
  return children;
}

/** 生成版本测试报告 docx（返回值可直接写盘为 .docx 文件）。options.ai 提供时，6.2 总体结论与第 7 章建议由 AI 叙事替代规则模板。 */
export async function buildVersionReportDocx(
  versionId: number,
  options: { operator?: string; ai?: ReportAiInsight | null; database?: AsyncQueryable } = {}
): Promise<Buffer> {
  const data = await gatherReportData(options.database || asyncDb, versionId);
  const helpers = createHelpers();
  const operator = String(options.operator || '').trim() || '测试组';
  const ai = options.ai || null;

  const page = { size: { width: 11906, height: 16838 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } };
  const header = new Header({
    children: [
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { after: 0 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: GRID_COLOR, space: 1 } },
        children: [
          new TextRun({
            text: `${data.project?.name || ''}　${data.version.name} 测试报告`,
            size: SMALL_SIZE,
            color: '7F7F7F',
            font: BODY_FONT,
          }),
        ],
      }),
    ],
  });
  const footer = new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun({ text: '第 ', size: SMALL_SIZE, color: '7F7F7F', font: BODY_FONT }),
          new TextRun({ children: [PageNumber.CURRENT], size: SMALL_SIZE, color: '7F7F7F', font: BODY_FONT }),
          new TextRun({ text: ' 页 / 共 ', size: SMALL_SIZE, color: '7F7F7F', font: BODY_FONT }),
          new TextRun({ children: [PageNumber.TOTAL_PAGES_IN_SECTION], size: SMALL_SIZE, color: '7F7F7F', font: BODY_FONT }),
          new TextRun({ text: ' 页', size: SMALL_SIZE, color: '7F7F7F', font: BODY_FONT }),
        ],
      }),
    ],
  });

  // 先构建全部正文，再生成目录：目录条目直接取自正文标题登记表，顺序与文档结构天然一致。
  const cover = coverChildren(data, helpers, operator);
  const docControl = docControlChildren(data, helpers, operator);
  const summary = summaryChildren(data, helpers, ai);
  const overview = overviewChildren(data, helpers, ai);
  const executionOverview = executionOverviewChildren(data, helpers, ai);
  const endpoint = endpointChildren(data, helpers, ai);
  const defect = defectChildren(data, helpers, ai);
  const risk = riskChildren(data, helpers, ai);
  const conclusion = conclusionChildren(data, helpers, ai);
  const suggestion = suggestionChildren(data, helpers, ai);
  const appendix = appendixChildren(data, helpers);

  const doc = new Document({
    creator: '测试管理系统',
    title: `${data.project?.name || ''} ${data.version.name} 测试报告`,
    description: '由测试管理系统自动生成的版本测试报告',
    features: { updateFields: true },
    styles: {
      default: {
        document: {
          run: { font: BODY_FONT, size: BODY_SIZE, color: '262626' },
          paragraph: { spacing: { line: LINE_150, after: 0 } },
        },
        // 覆盖内置 Heading 样式而非再声明同 id 样式，避免 styles.xml 出现重复 styleId。
        heading1: {
          run: H1_RUN,
          paragraph: { spacing: H1_SPACING, outlineLevel: 0, border: H1_BORDER },
        },
        heading2: {
          run: H2_RUN,
          paragraph: { spacing: H2_SPACING, outlineLevel: 1 },
        },
      },
      paragraphStyles: [
        {
          id: 'FrontMatterHeading',
          name: 'Front Matter Heading',
          basedOn: 'Normal',
          next: 'Normal',
          run: H1_RUN,
          paragraph: { spacing: H1_SPACING, border: H1_BORDER },
        },
        {
          id: 'TOC1',
          name: 'toc 1',
          basedOn: 'Normal',
          next: 'Normal',
          run: { size: BODY_SIZE, color: '262626', font: BODY_FONT },
          paragraph: { spacing: { before: 40, after: 60, line: 320 } },
        },
        {
          id: 'TOC2',
          name: 'toc 2',
          basedOn: 'Normal',
          next: 'Normal',
          run: { size: 22, color: '404040', font: BODY_FONT },
          paragraph: { indent: { left: FIRST_LINE_INDENT }, spacing: { after: 40, line: 320 } },
        },
      ],
    },
    sections: [
      { properties: { page }, children: cover },
      {
        properties: { page: { ...page, pageNumbers: { start: 1 } } },
        headers: { default: header },
        footers: { default: footer },
        children: [
          ...docControl,
          helpers.frontHeading('目　录', true),
          helpers.toc(),
          ...summary,
          ...overview,
          ...executionOverview,
          ...endpoint,
          ...defect,
          ...risk,
          ...conclusion,
          ...suggestion,
          ...appendix,
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}
