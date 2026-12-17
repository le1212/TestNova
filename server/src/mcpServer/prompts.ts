/**
 * MCP Prompts：预置资深测试工程师分析套路，客户端菜单一键选用。
 *
 * 模板只产出「指令文本」，指示 AI 按既定步骤调用本服务工具并按结构化口径输出结论；
 * 数据获取全部走 tools（先鉴权再查询的守卫不变），prompts 不携带任何业务数据。
 */

export interface McpPromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface McpPromptMessage {
  role: 'user';
  content: { type: 'text'; text: string };
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments: McpPromptArgument[];
  /** 把用户填写的参数渲染成指令消息。 */
  buildMessages: (args: Record<string, string>) => McpPromptMessage[];
}

/** 把参数拼进模板文本；未提供的可选参数显式降级为「不限定」，避免静默丢上下文。 */
function interpolate(template: string, args: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => (args[key] || '').trim() || '（未指定，请先用工具查询确定）');
}

const promptDefinitions: McpPromptDefinition[] = [
  {
    name: 'regression_round_analysis',
    description: '回归轮执行分析：按「概况 → 失败明细归因 → 未执行风险 → 行动建议」的资深测试套路出一份轮次分析结论。',
    arguments: [{ name: 'round_id', description: '轮次 ID（可先用 list_rounds 或 get_project_context 查询）', required: true }],
    buildMessages: (args) => [{
      role: 'user',
      content: { type: 'text', text: interpolate(`你是资深测试工程师。请分析轮次 {round_id} 的执行情况，严格按以下步骤使用工具取证后再下结论：

1. 调用 get_execution_summary（round_id）取得整体统计、未执行 P0/P1 清单、模块失败分布。
2. 调用 search_execution_records（round_id，result=failed）逐条查看失败明细：执行备注（含实际表现）、涉及端、关联缺陷；若条数多，按模块分组抽样但必须覆盖全部失败模块。
3. 归因分析：识别疑似共因（同一模块/同一端/备注中重复出现的关键词）；区分「产品缺陷」「环境/数据问题」「用例本身问题」三类。
4. 结合 get_execution_summary 中的未执行 P0/P1 清单评估遗漏风险。

输出结构（Markdown）：
- 概况：总用例数、通过/失败/阻塞/跳过、未执行
- 失败归因：按模块列失败数与代表性备注，标注疑似共因
- 风险：未执行的 P0/P1 及其影响
- 建议行动：按优先级列出（阻断问题修复、需要重跑的用例、需要补的数据/环境）`, args) },
    }],
  },
  {
    name: 'defect_root_cause',
    description: '缺陷根因分析：结合缺陷详情、关联用例与执行现场备注，给出按置信度排序的根因假设与复现/回归建议。',
    arguments: [{ name: 'defect_id', description: '缺陷 ID（可先用 search_defects 查询）', required: true }],
    buildMessages: (args) => [{
      role: 'user',
      content: { type: 'text', text: interpolate(`你是资深测试工程师。请对缺陷 {defect_id} 做根因分析，严格按以下步骤取证：

1. 调用 get_defect 取缺陷详情：复现步骤、严重度、关联用例与需求、评论补充信息。
2. 对关联的每个用例调用 get_case 与 search_execution_records（case_id 过滤），查看执行备注与实际表现，还原发现现场。
3. 分析：区分「必现/偶现」，结合备注中的环境、数据、步骤差异，提出根因假设。

输出结构（Markdown）：
- 现象复述：一句话 + 复现条件（来自复现步骤与执行备注）
- 根因假设：按置信度排序（高/中/低），每条附支持证据（引用具体备注/步骤）
- 复现建议：最小复现路径与需要的准备
- 回归建议：修复后应重点验证的场景（含受影响端）`, args) },
    }],
  },
  {
    name: 'coverage_gap_check',
    description: '测试覆盖查缺：按需求点与测试点两级覆盖口径交叉比对，产出缺口清单与补测优先级建议。',
    arguments: [
      { name: 'project_id', description: '项目 ID', required: true },
      { name: 'requirement_id', description: '可选：只分析该需求文档', required: false },
    ],
    buildMessages: (args) => [{
      role: 'user',
      content: { type: 'text', text: `你是资深测试工程师。请对项目 ${interpolate('{project_id}', args)} 做覆盖查缺${args.requirement_id?.trim() ? `（只看需求文档 ${args.requirement_id.trim()}）` : ''}，严格按以下步骤取证：

1. 调用 list_requirements 取需求文档清单与每份的需求点数量。
2. 对要分析的每份需求文档调用 get_requirement，取得每个需求点的覆盖标记。
3. 调用 search_test_points（coverage=uncovered）取得无任何用例覆盖的测试点清单；再用 search_test_points（coverage=covered）抽样核对覆盖质量（关联用例数是否过少）。
4. 交叉比对：需求点未覆盖 → 高危缺口；测试点未覆盖 → 中危缺口；单用例覆盖多点 → 关注用例粒度是否过粗。

输出结构（Markdown）：
- 覆盖总览：需求点覆盖率、测试点覆盖率（用数字说话）
- 缺口清单：按「需求点级 / 测试点级」分组，标注所属需求与优先级
- 补测建议：按优先级排序（P0 需求点缺口最优先），每条给出建议补的用例方向` },
    }],
  },
  {
    name: 'version_quality_report',
    description: '版本质量结论：对照准出门禁评估版本质量，给出是否建议发布的明确结论。',
    arguments: [{ name: 'version_id', description: '版本 ID（可先用 list_projects/get_project_context 定位）', required: true }],
    buildMessages: (args) => [{
      role: 'user',
      content: { type: 'text', text: interpolate(`你是资深测试工程师。请评估版本 {version_id} 的质量并给出发布建议，严格按以下步骤取证：

1. 调用 get_version_quality 取版本累计验收口径：用例×端最新结论、通过率、失败/阻塞分布、准出门禁达标情况。
2. 调用 list_rounds 取该版本全部轮次，识别未走完或未达准出门禁的轮次。
3. 调用 search_defects（version_id，only_open=true）取得未闭环缺陷，按严重度评估遗留风险。
4. 综合判断：通过率是否达到准出门禁、失败集中在哪些模块、未闭环缺陷是否阻断发布。

输出结构（Markdown）：
- 质量概况：版本累计通过率（区分本轮/累计口径）、缺陷总数与未闭环数
- 门禁对照：准出门禁要求 vs 实际达成，逐项标注达标/未达标
- 遗留风险：未闭环缺陷清单（严重度排序）与失败模块
- 结论：明确「建议发布 / 有条件发布（列条件）/ 暂缓发布」，一句话理由`, args) },
    }],
  },
];

export function listMcpPrompts(): readonly McpPromptDefinition[] {
  return promptDefinitions;
}

/** 按名称取模板并渲染消息；未知名称返回 null（HTTP 层转协议错误）。 */
export function renderMcpPrompt(name: string, args: Record<string, unknown>): McpPromptMessage[] | null {
  const definition = promptDefinitions.find((item) => item.name === name);
  if (!definition) return null;
  const stringArgs: Record<string, string> = {};
  for (const key of Object.keys(args || {})) {
    const value = (args as Record<string, unknown>)[key];
    if (value !== undefined && value !== null) stringArgs[key] = String(value);
  }
  return definition.buildMessages(stringArgs);
}
