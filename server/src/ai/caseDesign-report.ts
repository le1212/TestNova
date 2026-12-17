/** 需求测试点/用例生成：report。 */
/** Requirement test-point extraction, case generation and failure analysis. */
import { type GeneratedCase } from './caseDesign-scenarios.js';
import { factSimilarity, ensureCasePrecondition, assessGeneratedCase, flagThinComplexCoverage } from './caseDesign-generate.js';
import { type GenerateCasesOptions, type CaseGenerationResult, normalizeDocId, planCaseBatchesByDocument, loadRequirementPointContexts, resolveTestPointEndpoints, buildModuleCatalog, type PlannedCaseBatch } from './caseDesign-plan.js';
import { type TestPoint, isSplittableFailure, aiCallConcurrency } from './caseDesign-pointsA.js';
import { asyncDb } from '../db.js';
import { listProjectEndpoints } from '../modules/projects/index.js';
import { AiError, jsonCompletion } from './client.js';
import { mapWithConcurrency } from './concurrency.js';
import { MAX_CASES_PER_CALL, MAX_CASES_PER_POINT, planCaseBatches } from './caseBatchPlan.js';
import { formatRagContext, searchKnowledge } from './knowledge.js';
import { normalizeExpectedBySteps } from './caseExpectation.js';
import { skillContext } from './skills.js';
import { formatNumberedList } from '../lib/caseText.js';
import { bootstrapRequirementModules } from '../modules/requirements/index.js';
import { selectCaseBatchCoverage, type CaseBatchMode } from '../modules/tasks/index.js';
import { testPointDesignPromptText } from './testPointDesign.js';

/** 长文档分块后逐块调用模型（单次十秒级），以小并发池执行；并发再高容易触发服务限流（client 已带 429 退避）。 */
export async function generateCasesWithReport(
  projectId: number,
  testPoints: TestPoint[],
  opts: GenerateCasesOptions = {}
): Promise<CaseGenerationResult> {
  // 项目模块树为空时先按「端 → 需求分类」自动建树：否则 AI 没有可提名的模块，生成结果必然全部未分类
  await bootstrapRequirementModules(asyncDb, projectId, { onlyWhenEmpty: true });
  const pointRequirementIds = opts.pointRequirementIds && opts.pointRequirementIds.length === testPoints.length
    ? opts.pointRequirementIds
    : null;
  const distinctDocIds = pointRequirementIds
    ? new Set(pointRequirementIds.map(normalizeDocId))
    : new Set<number>();
  const isMultiDocument = Boolean(pointRequirementIds) && distinctDocIds.size > 1;
  const planned = isMultiDocument
    ? planCaseBatchesByDocument(testPoints, pointRequirementIds!, opts.count)
    : (() => {
        const single = planCaseBatches(testPoints, opts.count);
        const linkedDocId = pointRequirementIds?.find((id) => normalizeDocId(id) > 0);
        const singleDocId = linkedDocId != null ? normalizeDocId(linkedDocId) : null;
        return {
          totalTarget: single.totalTarget,
          batches: single.batches.map((batch) => ({
            ...batch,
            indexes: batch.points.map((_, index) => batch.offset + index),
            docKey: singleDocId,
          })),
        };
      })();
  const { totalTarget } = planned;
  // 显式条数小于批次数时部分批次目标为 0：不发请求，保证总量不超过用户设定
  const batches = planned.batches.filter((batch) => batch.target > 0);
  const sourceQuery = testPoints.map((point) => `${point.point} ${point.detail || ''}`).join('\n');
  // 需求点原文 + 点级分析：生成用例的事实来源，避免模型只凭测试点标题按通用经验补全
  const pointContextById = await loadRequirementPointContexts(projectId, opts.pointIds);
  // 权威端：点级优先、文档端兜底。有值时生成侧强制该端，AI 没有提名其他端的空间。
  const pointEndpoints = await resolveTestPointEndpoints(projectId, opts.pointIds, testPoints.length);
  const endpointRows = (await listProjectEndpoints(projectId, false)).map((row) => ({ id: Number(row.id), name: String(row.name) }));
  // 端名 → 端 id 索引（受控提名）：AI 按端名原样选择，服务端归一化后解析为 id，清单外置空
  const endpointIdsByName = new Map<string, number[]>();
  for (const row of endpointRows) {
    const key = row.name.trim().toLowerCase();
    endpointIdsByName.set(key, [...(endpointIdsByName.get(key) || []), row.id]);
  }
  const endpointNameById = new Map<number, string>(endpointRows.map((row) => [row.id, row.name] as [number, string]));
  // 权威端可能已停用/不在启用清单里：仍以点/文档归属为准，补进名称索引供强制落库
  for (const endpoint of pointEndpoints) {
    if (endpoint && !endpointNameById.has(endpoint.id)) endpointNameById.set(endpoint.id, endpoint.name);
  }
  const endpointHint = endpointRows.length
    ? `\n【项目适用端】${endpointRows.map((e) => e.name).join('、')}。` +
      '用例步骤必须与适用端的真实运行形态一致，禁止把 Web 专属概念写到非 Web 端：小程序/App 端没有浏览器、多标签页、URL 地址栏、localStorage、bfcache 等 Web 专属机制（本地缓存对应小程序/App 的存储 API，页面返回对应导航栈语义，机型/分辨率对应真机与开发工具模拟器）；浏览器兼容、多标签页同步这类用例只在项目存在 Web 端时才允许出现。' +
      '测试点行首标注了【端：X】的，其用例必须且只能属于 X 端（"endpoints" 填 ["X"]），步骤/前置/预期不得出现其他端的操作；未标注端的测试点才按项目适用端自行判断，"endpoints" 填端名数组（必须原样取自【项目适用端】，可多选；只有未标注端且多端表现一致的兼容类用例才填多个端）；确实无法判断才留空数组。'
    : '';
  // 模块受控提名：清单注入预算内，AI 按编号提名，导入前在工作台预览可见、导入时服务端二次校验
  const { nameById: moduleNameById, catalog: moduleCatalog } = await buildModuleCatalog(projectId);
  // 模型有时把模块写成名称而不是编号：名称归一化后反查，仍只接受清单内模块。
  const moduleKey = (value: string) => value.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const moduleIdByName = new Map<string, number>();
  for (const [id, name] of moduleNameById) {
    const full = moduleKey(name);
    if (!full) continue;
    if (!moduleIdByName.has(full)) moduleIdByName.set(full, id);
    const leaf = moduleKey(name.split('/').pop() || '');
    if (leaf && !moduleIdByName.has(leaf)) moduleIdByName.set(leaf, id);
  }
  const moduleHint = moduleCatalog
    ? `\n【项目模块清单】${moduleCatalog}。` +
      '为每条用例从清单中选一个最贴合的模块，"module" 填模块编号（数字）；有贴合的二级模块时优先选二级；确实没有贴合的才留空；禁止使用清单外的编号。'
    : '';
  const systemPrefix = await skillContext(projectId, `生成测试用例 ${testPoints.slice(0, 3).map((t) => t.point).join('、')}`);
  // RAG 按端隔离：管理端生成不参考小程序案例，反之亦然；未标端时保持全项目检索。
  const ragContextByEndpoint = new Map<number | null, string>();
  const endpointKeys = [...new Set<number | null>(pointEndpoints.map((endpoint) => endpoint?.id ?? null))];
  if (!endpointKeys.length) endpointKeys.push(null);
  await Promise.all(endpointKeys.map(async (endpointId) => {
    const hits = await searchKnowledge(projectId, sourceQuery, 6, endpointId == null ? {} : { endpointId }).catch(() => []);
    ragContextByEndpoint.set(endpointId, formatRagContext(hits));
  }));
  // 团队自定义模板注入（对标 MeterSphere 用例模板/设计方法）：正文拼在风格句之前，
  // 设计方法限定替换「按设计方法展开全部覆盖项」的枚举指引（缺省回落内置全集）
  const templateHint = opts.template?.system_template?.trim()
    ? `\n【团队用例模板】（以下为团队自定义规范，与本提示既有红线冲突时以红线为准）\n${opts.template.system_template.trim()}\n`
    : '';
  const methodHint = opts.template?.design_methods?.length
    ? `用例条数不设固定值，仅使用以下设计方法展开全部覆盖项：${opts.template.design_methods.join('、')}；简单展示点 1 条即可，复杂点按覆盖项拆条。`
    : '用例条数不设固定值，按测试点的设计方法展开全部覆盖项（等价类/边界/规则/状态/场景），简单展示点 1 条即可，复杂点按覆盖项拆条。';
  const systemSuffix =
    (opts.context ? `\n【业务场景上下文】${opts.context}\n用例必须贴合该业务链路的前后置关系，不要脱离场景单独设计。` : '') +
    endpointHint +
    moduleHint +
    templateHint +
    `\n你是资深测试工程师。请基于给出的测试点列表生成测试用例，风格要求：${opts.style || '详细'}。` +
    '每条用例必须围绕一个测试点，并把该测试点的方法、数据/条件、预期展开成可执行步骤；不得只写通用操作。' +
    '测试点给出需求依据（source_excerpt）或需求点原文时，用例中的具体文案、数值、字段名必须与依据一致；依据没有写的内容不要编造。' +
    '引用时间、金额、单号、手机号等具体数值时必须完整逐字复制到原文的每一位（如 2026-09-13 00:44:55 不得写成 00:44:），不得省略、改写或用「按实际」替代。' +
    '断言方向必须与测试点预期一致：测试点说某控件高亮/选中，用例不得写成相反状态，也不得新增测试点未断言的控件状态。' +
    '登录/协议拦截时机必须与需求点正文一致：不得把入口级登录/协议拦截与选择商品后的拦截混写；需求点明确堂食/预定点单入口不拦截时，入口步骤不得写登录/协议弹窗，选择商品步骤才写拦截。' +
    '每条用例只验证 source_point 指定的那一个测试点，不得串到其他测试点；预期结果必须唯一可判定，禁止「A 或 B」「按实际展示」这类二选一表述。' +
    '前置条件的第一条必须写入口（按端写明并进入被测页面，如「已登录小程序并进入分类页」「已登录管理后台并进入营销管理页」），之后再写数据与状态。' +
    '输出 JSON 对象，格式: {"cases": [{"title": "用例标题", "precondition": "1. 前置条件一\\n2. 前置条件二", ' +
    '"steps": ["步骤1","步骤2"], "expected": "步骤1预期：第一个可观察结果\\n步骤2预期：第二个可观察结果", "priority": "P0|P1|P2|P3", "type": "功能|接口|性能|兼容|安全", "tags": ["标签"], ' +
    '"module": 模块编号(数字，取自模块清单，没有贴合的留空), ' +
    '"endpoints": ["端名"], ' +
    '"source_point": 该用例主要验证的测试点序号(数字，对应输入列表序号)}]}。' +
    '用例标题要清晰包含被测对象与场景；步骤必须可执行、互不依赖；' + methodHint +
    '前置条件必须按条目逐条分行并用 1. 2. 3. 递增编号（JSON 字符串内用 \\n 换行）：前置条件不能为空，必须写清从系统入口到执行前状态的可执行前提（登录账号/角色、进入页面或菜单的路径、已具备的数据与状态），例如「1. 已使用运营管理端账号登录 2. 进入营销管理-瓷片区-编辑页」；确实无需特殊前置时写「无特殊前置，直接进入<目标页面>」。' +
    '预期结果必须按步骤分组：每一步写一行「步骤N预期：」，N 与 steps 序号一一对应，预期组数必须等于步骤数；该步骤的多条断言写在该组内（用「；」连接或分条），禁止再使用独立的 1. 2. 3. 平铺编号；只有一个步骤时也写成「步骤1预期：...」。' +
    '禁止输出「待确认」「待定」「视情况」等占位；需求信息不足时不要生成该分支。';
  // 文档理解按批次所属文档注入：跨文档批量时每批只看到自己文档的术语/规则，避免用错上下文
  const systemForBatch = (docKey: number | null, endpointId: number | null) => {
    const docContext = (docKey != null ? opts.docContextById?.get(docKey) : null) || opts.docContext;
    const ragContext = ragContextByEndpoint.get(endpointId) ?? '';
    return systemPrefix +
      (docContext ? `\n${docContext}\n用例的术语含义、业务规则与边界必须与【文档理解】一致。` : '') +
      (ragContext ? `\n${ragContext}` : '') +
      systemSuffix;
  };
  /** 批内只有一个权威端时，整批（含 source_point 漏填的用例）都强制该端；混端批次按引用点逐条强制。 */
  const endpointOfBatch = (batch: PlannedCaseBatch<TestPoint>): number | null => {
    const ids = new Set<number>(
      batch.indexes.map((globalIndex) => pointEndpoints[globalIndex]?.id).filter((id): id is number => Boolean(id))
    );
    return ids.size === 1 ? [...ids][0] : null;
  };
  const generationStyle: '简短' | '详细' = opts.style === '简短' ? '简短' : '详细';
  /** 本批涉及的需求点原文：同一需求点只注入一次，超长时显式截断。 */
  const requirementContextForBatch = (batch: PlannedCaseBatch<TestPoint>): string => {
    const ids = [...new Set(batch.indexes
      .map((globalIndex) => Number(opts.pointIds?.[globalIndex]))
      .filter((id) => Number.isInteger(id) && id > 0))];
    const text = ids
      .map((id) => {
        const ctx = pointContextById.get(id);
        if (!ctx) return '';
        return `需求点#${id} ${ctx.title}\n需求点原文：${ctx.description}${ctx.analysis ? `\n点级分析：${ctx.analysis}` : ''}`;
      })
      .filter(Boolean)
      .join('\n\n');
    return text.length > 6_000 ? `${text.slice(0, 6_000)}…` : text;
  };
  const promptForBatch = (batch: PlannedCaseBatch<TestPoint>, extraInstruction = ''): string => {
    const requirementContext = requirementContextForBatch(batch);
    const list = batch.points
      .map((point, index) => {
        const endpointName = pointEndpoints[batch.indexes[index]]?.name;
        const design = testPointDesignPromptText({
          title: point.point,
          category: point.category,
          technique: point.technique,
          priority: point.priority,
          precondition: point.precondition,
          method: point.method,
          test_data: point.test_data,
          expected: point.expected,
          source_excerpt: point.source_excerpt,
        });
        const legacyDetail = !point.method && !point.test_data && !point.expected && point.detail ? `\n说明：${point.detail}` : '';
        return `${index + 1}.${endpointName ? `【端：${endpointName}】` : ''} ${design}${legacyDetail}`;
      })
      .join('\n\n');
    return `${requirementContext ? `【需求点上下文】\n${requirementContext}\n\n` : ''}测试点列表：\n${list}\n\n请围绕上述测试点生成用例（参考约 ${batch.target} 条，实际条数按覆盖设计要素确定，1-${MAX_CASES_PER_POINT} 条）。用例条数不是覆盖标准：按测试点的 technique、test_data、expected 展开所有需要不同数据/状态分别执行的覆盖项——等价类覆盖有效/无效类，边界值覆盖上下边界与越界，决策表覆盖规则组合，状态迁移覆盖状态转移，场景类覆盖主流程/异常/备选；同一执行路径能一次验证的合并为一条，简单展示类 1 条即可，复杂点按覆盖项展开。不得为凑条数拆条，也不得漏掉测试点明确列出的数据/状态。${extraInstruction ? `\n\n${extraInstruction}` : ''}\n\n【输出契约（最高优先级）】本次调用由系统程序直接解析：顶层只能有 cases 键；每条必须包含 title、precondition、steps、expected、priority、type、source_point（数字，1..${batch.points.length}，对应上方测试点序号）；禁止使用 testCases、expectedResults 等替代键，禁止 markdown 代码块或解释。expected 必须是字符串，按「步骤N预期：」分组，组数等于 steps 数。`;
  };

  const caseText = (value: unknown): string => {
    if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean).join('\n');
    return String(value ?? '').trim();
  };
  /** 模型偶发输出数组字段：先合并为可读文本，再复用编号格式化。 */
  const caseField = (value: unknown): string => formatNumberedList(caseText(value));
  /** 步骤既可能是字符串数组，也可能是 {step, action, expected} 对象数组；对象里的预期一并回收。 */
  const parseCaseSteps = (value: unknown): { steps: string[]; embeddedExpected: string } => {
    // 整体是一个对象（不是步骤数组）时无法拆步骤，宁可留空让质量检查拦截，也不输出 [object Object]。
    if (value && typeof value === 'object' && !Array.isArray(value)) return { steps: [], embeddedExpected: '' };
    const items = Array.isArray(value) ? value : caseText(value).split(/\r?\n/);
    const steps: string[] = [];
    const embedded: string[] = [];
    for (const item of items) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const action = caseText((item as any).action ?? (item as any).操作 ?? (item as any).步骤 ?? (item as any).text ?? '');
        const expected = caseText((item as any).expected ?? (item as any).预期 ?? (item as any).预期结果 ?? '');
        if (action) steps.push(action);
        if (expected) embedded.push(expected);
        continue;
      }
      const text = caseText(item);
      if (text) steps.push(text);
    }
    return { steps, embeddedExpected: embedded.join('\n') };
  };
  const firstCaseValue = (raw: any, keys: string[]): unknown => {
    for (const key of keys) {
      const value = raw?.[key];
      if (value === undefined || value === null) continue;
      if (Array.isArray(value) ? value.length : String(value).trim()) return value;
    }
    return undefined;
  };
  /**
   * 用例 → 测试点下标：source_point 是首选；模型漏写时按单点批直读或标题/内容相似度兜底。
   * 没有兜底会让整批用例全部落成“未关联测试点”，覆盖统计和追溯链同时失效。
   */
  const resolveCasePointIndex = (raw: any, batch: PlannedCaseBatch<TestPoint>, caseTextValue: string): number | null => {
    const direct = Number(firstCaseValue(raw, ['source_point', 'sourcePoint', 'source_point_index', 'sourcePointIndex', 'test_point_index', 'testPointIndex', 'point_index', 'pointIndex']));
    if (Number.isInteger(direct) && direct >= 1 && direct <= batch.points.length) return batch.indexes[direct - 1];
    if (batch.points.length === 1) return batch.indexes[0];
    const title = caseText(raw?.title || raw?.name || raw?.caseTitle);
    const titleKey = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    let bestIndex = -1;
    let bestScore = 0;
    batch.points.forEach((point, index) => {
      const pointKey = point.point.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      if (titleKey && pointKey && (titleKey.includes(pointKey) || pointKey.includes(titleKey))) {
        bestIndex = index;
        bestScore = 1;
        return;
      }
      const score = factSimilarity(`${title} ${caseTextValue}`, `${point.point} ${point.expected || ''}`);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });
    return bestIndex >= 0 && bestScore >= 0.2 ? batch.indexes[bestIndex] : null;
  };
  /** 单批生成：首轮与补生成共用同一套映射，保证 test_point_index/quality_issues 口径一致。 */
  const runBatch = async (
    batch: PlannedCaseBatch<TestPoint>,
    label: string,
    extraInstruction = ''
  ): Promise<{ cases: GeneratedCase[]; error: string }> => {
    if (opts.signal?.aborted) throw new AiError('生成已取消');
    const batchEndpointId = endpointOfBatch(batch);
    try {
      const result = await jsonCompletion(promptForBatch(batch, extraInstruction), {
        system: systemForBatch(batch.docKey, batchEndpointId),
        max_tokens: 8000,
        signal: opts.signal,
        expectedKeys: ['cases', 'test_cases', 'testCases', 'testcases', '用例'],
        allowCompressRetry: false,
      });
      const cases = result?.cases ?? result?.test_cases ?? result?.testCases ?? result?.testcases ?? result?.['用例'];
      if (!Array.isArray(cases)) throw new AiError('AI 返回内容中没有用例数组（输出可能被截断）');
      const mapped: GeneratedCase[] = cases.map((c: any) => {
        const title = caseText(firstCaseValue(c, ['title', 'name', 'caseTitle', '用例标题', '用例名称']));
        const parsedSteps = parseCaseSteps(firstCaseValue(c, ['steps', '测试步骤', '操作步骤']));
        const steps = parsedSteps.steps;
        const explicitExpected = firstCaseValue(c, ['expected', 'expectedResults', 'expected_results', 'expectations', 'expect', '预期结果']);
        // 预期结果不能走 formatNumberedList：它会把「步骤N预期：」分组逐行编号，反而破坏结构
        const rawExpected = caseText(explicitExpected ?? parsedSteps.embeddedExpected);
        const expected = normalizeExpectedBySteps(rawExpected, steps).expected;
        const precondition = caseField(firstCaseValue(c, ['precondition', 'preconditions', 'pre_conditions', 'preCondition', '前置条件']));
        const caseTypeRaw = caseText(firstCaseValue(c, ['type', 'caseType', '类型']));
        const caseType = ['功能', '接口', '性能', '兼容', '安全'].includes(caseTypeRaw) ? caseTypeRaw : '功能';
        const citedGlobalIndex = resolveCasePointIndex(c, batch, `${title} ${steps.join(' ')} ${expected}`);
        // 受控提名落编号：先按数字认编号，再按模块名反查清单；清单外/编造一律置空，导入侧还有第二道归属校验
        const moduleRaw = firstCaseValue(c, ['module', 'moduleId', 'module_id', '模块']);
        const nominatedModuleId = Number(moduleRaw) || 0;
        const moduleId = nominatedModuleId && moduleNameById.has(nominatedModuleId)
          ? nominatedModuleId
          : moduleIdByName.get(moduleKey(caseText(moduleRaw))) ?? null;
        // 涉及端受控提名：端名归一化后解析为 id，清单外端名丢弃
        const endpointRaw = firstCaseValue(c, ['endpoints', 'endpointNames', 'endpoint_names', 'endpoint', 'end', '适用端', '涉及端']);
        const endpointNames: string[] = Array.isArray(endpointRaw)
          ? endpointRaw.map((name: any) => String(name).trim()).filter(Boolean)
          : caseText(endpointRaw).split(/[，,、]/).map((name) => name.trim()).filter(Boolean);
        const nominatedEndpointIds: number[] = [
          ...new Set<number>(
            endpointNames
              .map((name) => name.toLowerCase())
              .flatMap((key: string): number[] => endpointIdsByName.get(key) || [])
          ),
        ];
        // 权威端覆盖 AI 提名：引用点有端 → 强制该端；批内端点唯一 → 整批强制；只有未标端才保留提名
        const citedEndpoint = citedGlobalIndex == null ? null : pointEndpoints[citedGlobalIndex] ?? null;
        const forcedEndpointId = citedEndpoint?.id ?? batchEndpointId ?? null;
        const effectiveEndpointIds = forcedEndpointId ? [forcedEndpointId] : nominatedEndpointIds;
        const targetName = moduleId != null
          ? moduleNameById.get(moduleId) ?? null
          : (citedGlobalIndex == null ? null : testPoints[citedGlobalIndex]?.point ?? null);
        const priorityRaw = caseText(firstCaseValue(c, ['priority', '优先级', '级别']));
        const priority = (['P0', 'P1', 'P2', 'P3'] as const).find((value) => value === priorityRaw) ?? 'P2';
        const tagsRaw = firstCaseValue(c, ['tags', '标签']);
        const tags = Array.isArray(tagsRaw)
          ? tagsRaw.map((tag: any) => String(tag).trim()).filter(Boolean)
          : caseText(tagsRaw).split(/[，,、;]/).map((tag) => tag.trim()).filter(Boolean);
        const mappedCase: GeneratedCase = {
          title,
          precondition: ensureCasePrecondition(precondition, {
            pointPrecondition: citedGlobalIndex == null ? '' : testPoints[citedGlobalIndex]?.precondition,
            type: caseType,
            target: targetName || undefined,
            endpointName: effectiveEndpointIds[0] ? endpointNameById.get(effectiveEndpointIds[0]) : undefined,
            feature: citedGlobalIndex == null ? '' : pointContextById.get(Number(opts.pointIds?.[citedGlobalIndex]))?.title || '',
          }),
          steps,
          expected,
          priority,
          type: caseType,
          tags,
          // source_point 是批内局部序号：映射回全局测试点下标，再落到需求点/测试点归属
          requirement_point_id: opts.pointIds ? (citedGlobalIndex == null ? null : opts.pointIds[citedGlobalIndex] ?? null) : undefined,
          test_point_index: citedGlobalIndex,
          test_point_id: citedGlobalIndex == null ? null : testPoints[citedGlobalIndex]?.test_point_id ?? null,
          module_id: moduleId,
          module_name: moduleId != null ? moduleNameById.get(moduleId) ?? null : null,
          endpoint_ids: effectiveEndpointIds,
          endpoint_names: effectiveEndpointIds.map((id) => endpointNameById.get(id) || '').filter(Boolean),
        };
        const assessment = assessGeneratedCase(
          mappedCase,
          generationStyle,
          citedGlobalIndex == null ? null : testPoints[citedGlobalIndex] ?? null,
          { sourceText: mappedCase.requirement_point_id ? pointContextById.get(Number(mappedCase.requirement_point_id))?.description || '' : '' },
        );
        mappedCase.quality_issues = assessment.issues;
        mappedCase.blocking_issues = assessment.blocking;
        return mappedCase;
      });
      return { cases: mapped, error: '' };
    } catch (error: any) {
      return { cases: [], error: `${label}：${error?.message || '生成失败'}` };
    }
  };

  /**
   * 截断/JSON 失败时按测试点对半拆批重跑：生成侧不再用「压缩字段/减少条数」的降级重试，
   * 避免为了凑齐 JSON 把详细度压没；拆到单个测试点仍失败才把错误上报。
   */
  const runBatchWithSplit = async (
    batch: PlannedCaseBatch<TestPoint>,
    label: string,
    extraInstruction = '',
    depth = 0,
    mode: CaseBatchMode = 'main'
  ): Promise<{ cases: GeneratedCase[]; error: string }> => {
    const outcome = await runBatch(batch, label, extraInstruction);
    // 只持久化“确实产出了用例”的成功批次：空结果仍交给补生成逻辑，不能标记为已覆盖
    if (!outcome.error && outcome.cases.length && opts.checkpoint) {
      try {
        await opts.checkpoint.save({
          mode,
          docKey: batch.docKey,
          pointIndexes: [...batch.indexes],
          target: batch.target,
          cases: outcome.cases,
        });
      } catch (error) {
        // 断点写失败不能吞掉已经生成的用例；任务仍可完成，只是失去这次恢复能力
        console.error('[ai] 用例生成批次断点写入失败：', error);
      }
    }
    const canSplit = Boolean(outcome.error)
      && depth < 2
      && batch.points.length > 1
      && batch.target >= 2
      && isSplittableFailure(outcome.error);
    if (!canSplit) return outcome;
    const middle = Math.ceil(batch.points.length / 2);
    const leftTarget = Math.max(1, Math.min(batch.target - 1, Math.round((batch.target * middle) / batch.points.length)));
    const rightTarget = batch.target - leftTarget;
    const left: PlannedCaseBatch<TestPoint> = {
      ...batch,
      offset: batch.indexes[0],
      points: batch.points.slice(0, middle),
      indexes: batch.indexes.slice(0, middle),
      target: leftTarget,
    };
    const right: PlannedCaseBatch<TestPoint> = {
      ...batch,
      offset: batch.indexes[middle],
      points: batch.points.slice(middle),
      indexes: batch.indexes.slice(middle),
      target: rightTarget,
    };
    // 拆批是失败恢复路径：串行跑两半，避免在外层并发之上再叠一层并发把供应商限流打满
    const leftOutcome = await runBatchWithSplit(left, `${label}-左`, extraInstruction, depth + 1, mode);
    const rightOutcome = rightTarget > 0
      ? await runBatchWithSplit(right, `${label}-右`, extraInstruction, depth + 1, mode)
      : { cases: [], error: '' };
    return {
      cases: [...leftOutcome.cases, ...rightOutcome.cases],
      error: [leftOutcome.error, rightOutcome.error].filter(Boolean).join('；'),
    };
  };

  /**
   * 带断点恢复的批次执行：先用已成功批次覆盖目标点集，只补缺失的点；
   * 父批次被拆成子批次后，重启时仍能靠子批次的点集合判断父批次已完成。
   */
  const runBatchWithCheckpoint = async (
    batch: PlannedCaseBatch<TestPoint>,
    mode: CaseBatchMode,
    label: string,
    extraInstruction = ''
  ): Promise<{ cases: GeneratedCase[]; error: string }> => {
    const coverage = opts.checkpoint
      ? selectCaseBatchCoverage(opts.checkpoint.entries, { mode, docKey: batch.docKey, pointIndexes: batch.indexes })
      : null;
    if (coverage && coverage.covered.size === batch.indexes.length) {
      return { cases: coverage.cases, error: '' };
    }
    let target = batch;
    let resumedCases: GeneratedCase[] = [];
    if (coverage && coverage.covered.size) {
      const missing = batch.indexes.filter((index) => !coverage.covered.has(index));
      const remainingTarget = Math.max(missing.length, batch.target - coverage.coveredTarget);
      target = {
        ...batch,
        offset: missing[0],
        indexes: missing,
        points: missing.map((index) => testPoints[index]),
        target: Math.min(MAX_CASES_PER_CALL, remainingTarget),
      };
      resumedCases = coverage.cases;
    }
    const outcome = await runBatchWithSplit(target, label, extraInstruction, 0, mode);
    return { cases: [...resumedCases, ...outcome.cases], error: outcome.error };
  };

  let doneBatches = 0;
  let generatedCases = 0;
  let totalBatches = batches.length;
  const reportProgress = () => opts.onProgress?.({ done: doneBatches, total: totalBatches, cases: generatedCases });
  reportProgress();
  const outcomes = await mapWithConcurrency(batches, aiCallConcurrency(), async (batch, index) => {
    const outcome = await runBatchWithCheckpoint(batch, 'main', `第 ${index + 1}/${batches.length} 批`);
    doneBatches += 1;
    generatedCases += outcome.cases.length;
    reportProgress();
    return outcome;
  });
  if (opts.signal?.aborted) throw new AiError('生成已取消');
  let merged: GeneratedCase[] = [];
  const failures: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.error) failures.push(outcome.error);
    merged.push(...outcome.cases);
  }

  // 覆盖/详细度缺口补生成：只重跑“没有任何用例”或“所有用例都被标记详细度不足”的测试点，
  // 避免整单重跑；补生成成功的点替换旧结果，失败则保留原结果并标记问题。
  const casesByIndex = new Map<number, GeneratedCase[]>();
  for (const item of merged) {
    if (typeof item.test_point_index === 'number') {
      const list = casesByIndex.get(item.test_point_index) || [];
      list.push(item);
      casesByIndex.set(item.test_point_index, list);
    }
  }
  const allPointIndexes = [...new Set(batches.flatMap((batch) => batch.indexes))];
  const weakIndexes = allPointIndexes.filter((index) => {
    const list = casesByIndex.get(index) || [];
    return !list.length || list.every((item) => (item.quality_issues?.length ?? 0) > 0);
  });
  const MAX_AUTO_RETRY_POINTS = 60;
  const retryIndexes = weakIndexes.slice(0, MAX_AUTO_RETRY_POINTS);
  if (retryIndexes.length) {
    const retryPoints = retryIndexes.map((index) => testPoints[index]);
    // 补生成同样按文档分组：跨文档时同一批不能共享两个【文档理解】，否则又回到“串上下文”的老问题
    const retryPointRequirementIds = retryIndexes.map((index) => pointRequirementIds?.[index] ?? null);
    const retryLocalBatches: Array<PlannedCaseBatch<TestPoint>> = pointRequirementIds
      ? planCaseBatchesByDocument(retryPoints, retryPointRequirementIds, retryIndexes.length * 2).batches
      : planCaseBatches(retryPoints, retryIndexes.length * 2).batches.map((batch) => ({
          ...batch,
          indexes: batch.points.map((_, offset) => batch.offset + offset),
          docKey: null,
        }));
    const retryBatches: Array<PlannedCaseBatch<TestPoint>> = retryLocalBatches
      .map((batch) => {
        const globalIndexes = batch.indexes.map((index) => retryIndexes[index]);
        return { ...batch, offset: globalIndexes[0], indexes: globalIndexes };
      })
      .filter((batch) => batch.target > 0);
    totalBatches += retryBatches.length;
    reportProgress();
    const retried = await mapWithConcurrency(retryBatches, aiCallConcurrency(), async (batch, index) => {
      const outcome = await runBatchWithCheckpoint(
        batch,
        'refill',
        `补生成第 ${index + 1}/${retryBatches.length} 批`,
        '【补生成要求】上一个批次没有为这些测试点生成用例，或生成的用例缺少步骤/逐条预期。请按每个测试点的设计方法补齐所有缺失覆盖项，每点至少一条完整用例，并严格展开测试点的方法、数据/条件、预期。'
      );
      doneBatches += 1;
      generatedCases += outcome.cases.length;
      reportProgress();
      return outcome;
    });
    const retryCases = retried.flatMap((outcome) => {
      if (outcome.error) failures.push(outcome.error);
      return outcome.cases;
    });
    const retryByIndex = new Map<number, GeneratedCase[]>();
    for (const item of retryCases) {
      if (typeof item.test_point_index !== 'number') continue;
      const list = retryByIndex.get(item.test_point_index) || [];
      list.push(item);
      retryByIndex.set(item.test_point_index, list);
    }
    const retrySet = new Set(retryIndexes);
    merged = merged.filter((item) =>
      !(typeof item.test_point_index === 'number' && retrySet.has(item.test_point_index) && retryByIndex.has(item.test_point_index))
    );
    merged.push(...retryCases);
  }
  if (weakIndexes.length > retryIndexes.length) {
    failures.push(`仍有 ${weakIndexes.length - retryIndexes.length} 个测试点未覆盖或详细度不足，可在工作台使用「补生成未覆盖测试点」`);
  }
  flagThinComplexCoverage(merged, testPoints);
  if (!merged.length) throw new AiError(`未能生成用例，请调整测试点或参数后重试${failures[0] ? `：${failures[0]}` : ''}`);
  return { cases: merged, failures, totalTarget };
}

export interface FailureAnalysis {
  bug_reports: { title: string; severity: string; reproduction_steps: string[]; expected: string; actual: string; suggestion: string }[];
}
