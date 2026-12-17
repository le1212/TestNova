/** 验收报告前置章节：封面、文档控制、执行摘要与总览。 */
import {
  AlignmentType, BorderStyle, Paragraph, TextRun, } from 'docx';
import type { VersionAcceptance } from './versionAcceptance.js';
import type { ReportAiInsight } from './reportGenerator.js';
import type { ReportData } from './reportDocxData.js';
import { endpointViews, type DocChild, type Helpers } from './reportDocxHelpers.js';
import * as S from './reportDocxStyle.js';
const { BODY_FONT, HEAD_FONT, SMALL_SIZE, HEAD_COLOR, fmt, ratio, today } = S;


export function coverChildren(data: ReportData, helpers: Helpers, operator: string): DocChild[] {
  const { version, project, endpoints, rounds, executors, totalCases } = data;
  const endpointNames = endpoints.map((item) => item.name).join(' · ');
  const people = executors.length ? `${executors.slice(0, 8).join('、')}${executors.length > 8 ? ` 等 ${executors.length} 人` : ''}` : '未登记';
  return [
    new Paragraph({
      alignment: AlignmentType.RIGHT,
      spacing: { after: 0 },
      children: [new TextRun({ text: '内部资料', size: SMALL_SIZE, color: '7F7F7F', font: BODY_FONT, characterSpacing: 40 })],
    }),
    helpers.spacer(1400),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 200 },
      children: [new TextRun({ text: project?.name || '', bold: true, size: 36, color: HEAD_COLOR, font: HEAD_FONT, characterSpacing: 40 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 160 },
      children: [new TextRun({ text: `${version.name} 测试报告`, bold: true, size: 52, color: HEAD_COLOR, font: HEAD_FONT, characterSpacing: 20 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: HEAD_COLOR, space: 6 } },
      children: [new TextRun({ text: '', size: 2 })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 520 },
      children: [new TextRun({ text: endpointNames ? `（${endpointNames}）` : '', size: 24, color: '595959', font: BODY_FONT })],
    }),
    helpers.keyValueTable([
      ['报告编号', `TR-${version.code || 'NA'}-${String(version.id).padStart(3, '0')}`],
      ['报告版本', 'V1.0'],
      ['密    级', '内部资料'],
      ['测试类型', `版本测试（共 ${rounds.length} 轮执行）`],
      ['被测系统', `${project?.name || ''}${endpointNames ? `（${endpointNames}）` : ''}`],
      ['编制单位', '测试组'],
      ['编制日期', today()],
      ['测试人员', people],
      ['用例规模', `${fmt(totalCases)} 条版本用例`],
      ['编制人', operator],
    ]),
  ];
}

export function docControlChildren(data: ReportData, helpers: Helpers, operator: string): DocChild[] {
  const { project, version, rounds, totalCases, defectTotal } = data;
  return [
    helpers.frontHeading('文档控制'),
    helpers.body(
      `本文档为${project?.name || ''}${version.name}的版本测试报告，记录该版本的用例资产、执行结果、缺陷修复验证、遗留问题与质量结论。报告数据取自测试管理系统内的用例库、执行记录与缺陷库，用于版本发布评审与后续回归基线。`
    ),
    helpers.body('文档版本历史如下：'),
    helpers.caption('文档版本历史'),
    helpers.table(
      ['版本', '日期', '修订说明', '修订内容', '编制'],
      [10, 14, 14, 48, 14],
      [['V1.0', today(), '初稿', `依据系统执行数据自动生成：${rounds.length} 轮执行、${fmt(totalCases)} 条版本用例、缺陷库 ${fmt(defectTotal)} 个缺陷。`, operator]],
      { leftCols: [3] }
    ),
    helpers.body(
      '术语说明：通过（PASS，实际结果符合预期）、失败（FAIL，实际结果与预期不符）、阻塞（BLOCK，因环境或依赖问题无法完成执行）、跳过（SKIP，本轮不纳入执行）；验收通过率 = 按各用例最新执行结论判为通过的用例数 / 已执行用例数；执行率 = 已执行用例数 / 版本用例总数。',
      { before: 120 }
    ),
  ];
}

/** 验收结论口径：失败与阻塞清零、通过率达标才算通过；跳过与部分端未执行需在评审中确认。 */
export function acceptanceVerdict(stats: VersionAcceptance): string {
  if (!stats.executed) return '当前版本尚无有效执行记录，不具备验收条件。';
  const pending = stats.skipped + stats.partial;
  if (stats.failed === 0 && stats.blocked === 0 && stats.passRate >= 95) {
    return pending > 0
      ? `版本累计结果无失败与阻塞，验收通过；另有 ${fmt(pending)} 条跳过或部分端未执行的用例，需在发布评审中确认处置。`
      : '版本累计结果无失败与阻塞，测试通过，具备发布准入条件。';
  }
  if (stats.passRate >= 80) {
    return stats.failed + stats.blocked > 0
      ? `验收通过率 ${stats.passRate}% 已达基本质量水平，遗留失败 ${fmt(stats.failed)} 条、阻塞 ${fmt(stats.blocked)} 条需修复并回归后关闭。`
      : `验收通过率 ${stats.passRate}% 已达基本质量水平，但仍有 ${fmt(pending)} 条跳过或部分端未执行用例，需补齐验证后再确认准入。`;
  }
  return `验收通过率 ${stats.passRate}% 未达验收目标，暂不建议发布，需完成缺陷修复、阻塞排除与补充测试。`;
}

export function summaryChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { project, version, blocks, overall, defectTotal, defectByStatus, openDefectTotal, linkedDefectNos, failedRecords, totalCases, acceptance: stats } = data;
  const verdict = acceptanceVerdict(stats);
  const opening =
    ai?.summary?.trim() ||
    `${project?.name || ''}${version.name} 共执行 ${blocks.length} 轮测试。` +
      (stats.executed
        ? `版本用例 ${fmt(totalCases)} 条，已执行 ${fmt(stats.executed)} 条（执行率 ${stats.executeRate}%）；按每条用例各适用端在全部轮次中的最新结果汇总：通过 ${fmt(stats.passed)} 条、失败 ${fmt(stats.failed)} 条、阻塞 ${fmt(stats.blocked)} 条、跳过 ${fmt(stats.skipped)} 条${stats.partial ? `、部分端未执行 ${fmt(stats.partial)} 条` : ''}，验收通过率 ${stats.passRate}%。${verdict}`
        : `版本关联用例 ${fmt(totalCases)} 条，尚未产生有效执行记录。`);
  const endpointLine = stats.byEndpoint
    .map((row) => (row.executed ? `${row.endpoint} 通过 ${fmt(row.passed)}/${fmt(row.executed)}（${row.passRate}%）` : `${row.endpoint} 适用 ${fmt(row.cases)} 条、尚未执行`))
    .join('、');
  return [
    helpers.h1('执行摘要', true),
    helpers.body(opening),
    helpers.body(
      endpointLine
        ? `分端验收情况（版本累计）：${endpointLine}。执行过程累计登记执行记录 ${fmt(overall.executed)} 条（按轮次记录计，含同一用例多端与多次执行）。`
        : `执行过程累计登记执行记录 ${fmt(overall.executed)} 条。`
    ),
    helpers.body(
      `缺陷方面：项目累计登记缺陷 ${fmt(defectTotal)} 个（已关闭 ${fmt(defectByStatus.find((row) => row.k === 'closed')?.n || 0)} 个、未闭环 ${fmt(openDefectTotal)} 个）；执行过程中产生失败记录 ${fmt(failedRecords.length)} 条（按轮次 × 用例 × 端去重），按最新结论仍失败 ${fmt(stats.failed)} 条，关联缺陷 ${fmt(linkedDefectNos.length)} 个。版本内尚未执行的用例 ${fmt(stats.unexecuted)} 条。`
    ),
    helpers.body(
      `口径说明：本报告以测试管理系统的执行记录为统计口径。验收指标按版本全部轮次、每条用例在各适用端的最新一次有效执行结果汇总，多端用例任一端未通过即不计通过；各轮次数据仅反映该轮批次范围（通常为回归或补测子集），不作为验收结论。失败记录明细按（轮次 × 用例 × 端）去重保留最新结果。数据时点 ${data.generatedAt}。`
    ),
  ];
}

export function overviewChildren(data: ReportData, helpers: Helpers, ai?: ReportAiInsight | null): DocChild[] {
  const { project, version, totalCases, blocks, overall, acceptance, requirementCount, requirementPointCount, coverage, automationCount, executors, rounds } = data;
  const children: DocChild[] = [helpers.h1('1　测试概述')];

  children.push(helpers.h2('1.1　测试目的'));
  children.push(
    helpers.body(
      `本次测试针对${project?.name || ''}${version.name}版本开展，测试目的包括：一是基于版本用例集核验各被测端在版本范围内的功能符合性、链路完整性与异常处理能力；二是依据执行结果评估版本发布准入条件；三是跟踪缺陷修复与回归验证情况，识别遗留风险并明确后续工作。`
    )
  );

  children.push(helpers.h2('1.2　测试范围'));
  children.push(
    helpers.body(
      `测试范围覆盖版本关联用例 ${fmt(totalCases)} 条，按被测端与用例适用端划分如下。用例适用端为多选，未指定适用端的用例计入「不分端」；执行覆盖与通过率为版本累计口径（各轮最新结论）。`
    )
  );
  if (ai?.scope?.trim()) children.push(helpers.body(ai.scope.trim()));
  children.push(helpers.caption('测试范围与被测端执行覆盖（版本累计口径）'));
  const rangeRows = endpointViews(data).map((row) => [
    row.endpoint,
    fmt(row.cases),
    fmt(row.executed),
    fmt(row.passed),
    fmt(Math.max(0, row.executed - row.passed)),
    row.executed ? `${row.passRate}%` : '—',
  ]);
  rangeRows.push([
    '合计',
    fmt(totalCases),
    fmt(acceptance.executed),
    fmt(acceptance.passed),
    fmt(acceptance.executed - acceptance.passed),
    acceptance.executed ? `${acceptance.passRate}%` : '—',
  ]);
  children.push(helpers.table(['被测端', '适用用例数', '已执行用例', '通过用例', '未通过', '通过率'], [28, 15, 15, 13, 13, 16], rangeRows, { leftCols: [0] }));
  children.push(
    helpers.sourceNote('用例库（版本关联用例与适用端）、执行记录（版本全部轮次，按用例 × 被测端取最新结论）；适用用例按去重计数，用例可适用多端，适用用例合计可大于版本用例总数；未通过 = 已执行 − 通过，含失败、阻塞、跳过与部分端未执行')
  );

  children.push(helpers.h2('1.3　测试依据'));
  const basisParts = [`版本关联用例 ${fmt(totalCases)} 条`];
  if (requirementCount > 0) basisParts.unshift(`需求文档 ${fmt(requirementCount)} 份（需求点 ${fmt(requirementPointCount)} 个）`);
  if (coverage.total > 0) {
    basisParts.push(
      `业务场景 ${fmt(coverage.total)} 个（E2E 用例覆盖 ${fmt(coverage.e2e_covered)} 个，${coverage.e2e_rate}%；点级覆盖 ${fmt(coverage.point_covered)} 个，${coverage.point_rate}%，E2E 不计入）`
    );
  }
  children.push(helpers.body(`测试依据包括：${basisParts.join('、')}。需求与用例在系统内建立追溯关系，执行结果与缺陷同步关联至对应用例。`));

  children.push(helpers.h2('1.4　测试环境与执行情况'));
  const spans = blocks.map((block) => block.first_at).filter(Boolean).sort();
  const spanEnd = blocks.map((block) => block.last_at).filter(Boolean).sort();
  const planText =
    version.plan_start || version.plan_end ? `版本计划周期 ${version.plan_start || '—'} 至 ${version.plan_end || '—'}，` : '';
  children.push(
    helpers.body(
      `${planText}实际执行自 ${spans[0] || '—'} 至 ${spanEnd[spanEnd.length - 1] || '—'}，参与执行人员 ${executors.length ? `${executors.length} 人（${executors.join('、')}）` : '未登记'}。各轮次执行情况如下：`
    )
  );
  children.push(helpers.caption('各轮次测试环境与执行情况'));
  children.push(
    helpers.table(
      ['轮次', '状态', '执行时间', '执行人', '执行记录', '通过率'],
      [18, 12, 30, 16, 12, 12],
      rounds.length
        ? blocks.map((block) => [
            block.round.name,
            block.round.status === 'closed' ? '已关闭' : '进行中',
            `${block.first_at || '—'} ~ ${block.last_at || '—'}`,
            block.executors.join('、') || '—',
            fmt(block.stats.executed),
            `${block.stats.pass_rate}%`,
          ])
        : [['—', '—', '—', '—', '0', '—']],
      { leftCols: [0, 2, 3], size: 18 }
    )
  );
  children.push(helpers.sourceNote('执行记录（exec_records）'));

  children.push(helpers.h2('1.5　测试方法与工具'));
  const methodText =
    ai?.method?.trim() ||
    '测试以手工功能测试为主、自动化执行辅助。用例设计覆盖等价类划分、边界值分析、场景法与端到端链路；' +
      `本版本共登记执行记录 ${fmt(overall.executed)} 条，其中自动化执行 ${fmt(automationCount)} 条` +
      (overall.executed ? `（占 ${ratio(automationCount, overall.executed)}%）` : '') +
      '。执行结果、缺陷与证据均在测试管理系统内在线登记，保证统计口径与执行过程一致。';
  children.push(helpers.body(methodText));
  return children;
}
