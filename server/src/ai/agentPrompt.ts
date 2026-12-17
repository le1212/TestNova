/** Agent 系统提示词与环境上下文（含涉及端缓存、模式约束、知识库检索）。 */
import { searchKnowledge, formatRagContext } from './knowledge.js';
import { memorySystemContext } from './agentTools.js';
import { skillContext } from './skills.js';
import { getProjectContext } from '../repositories/mcpTools.js';
import { findProjectName } from '../modules/projects/index.js';
import type { AgentMode } from './controlPlane.js';

/** 寒暄/确认类短句没有可检索的语义，跳过系统提示里的知识库检索（整句匹配，不误伤「继续把用例加入版本」这类指令） */
const SMALLTALK_RE = /^(你好|您好|哈喽|hello|hi|hey|在吗|在么|谢谢|多谢|感谢|thanks|thank you|ok|okay|好的|好嘞|收到|嗯|明白|继续|测试)[\s!！。.,，、?？~…]*$/i;

/** 涉及端清单按项目缓存，避免每轮对话都查库；端配置变更最多延迟一分钟生效。 */
let endpointCache: { projectId: number; names: string[]; at: number } | null = null;

async function environmentContext(projectId: number): Promise<string> {
  const project = await findProjectName(projectId);
  if (!endpointCache || endpointCache.projectId !== projectId || Date.now() - endpointCache.at > 60_000) {
    const rows = (await getProjectContext(projectId)).endpoints as Array<{ name: string }>;
    endpointCache = { projectId, names: rows.map((row) => String(row.name)), at: Date.now() };
  }
  const now = new Date();
  // 只注入日期不注入时分秒：系统提示每轮都参与前缀缓存，精确到秒会让缓存整段失效
  const dateText = now.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long' });
  return [
    '【当前环境事实】',
    `- 当前日期：${dateText}`,
    project?.name ? `- 当前项目：${project.name}（ID ${projectId}）` : `- 当前项目 ID：${projectId}`,
    endpointCache.names.length ? `- 项目涉及端：${endpointCache.names.join('、')}` : '- 项目尚未配置涉及端',
  ].join('\n');
}

function modeContext(mode: AgentMode): string {
  if (mode === 'plan') {
    return '【当前模式：只读规划】只能查询与分析，禁止修改项目数据。请先给出可执行方案、影响范围与风险，由用户切换到执行模式后再实施。';
  }
  if (mode === 'yolo') {
    return '【当前模式：自动执行】除管理员专属能力外不再逐项确认。执行前必须自行核对目标与范围，执行后说明改动了什么。';
  }
  return '【当前模式：标准执行】删除、合并、执行本地命令等高危操作会请求用户确认；被拒绝时不要重复尝试，改为说明方案或询问替代做法。';
}

export async function buildSystemPrompt(projectId: number, userText: string, extra?: string, userKey?: number, mentionedSkills: string[] = [], mode: AgentMode = 'build'): Promise<string> {
  const base =
    '你是测试用例管理系统的 AI 助手，帮助用户完成测试相关工作：解释用例、建议测试方案、生成用例、分析执行结果等。' +
    '回答使用简体中文，简洁专业，回复中不要使用任何 emoji 表情符号。' +
    '你可以调用工具查询用例库、执行记录与统计信息，也可以控制本地机器（命令/脚本/文件）来排查问题。' +
    '仅在需要项目数据、系统操作或本地环境排查时调用工具；纯概念问答、方法论解释与闲聊不需要工具，直接回答。' +
    '工具调用失败时应向用户说明原因；仅真正的多步复杂任务才创建任务清单（update_todo_list），简单任务直接执行，不要为更新清单浪费轮次；耗时任务可后台执行（task_create）后再查询。' +
    '无依赖的多个查询应在同一轮并行发起多个工具调用，减少往返；工具调用轮次之间不要输出长篇过程性文字，直接继续调用，拿到全部结果后再统一陈述结论。' +
    '当用户明确要求“保存、写入、补充到系统”，或以指令方式布置任务（如“把…筛出来加入版本”“创建轮次”“把某模块用例加入专项测试”）时，这就是明确的写入要求：先用查询工具确定目标与范围，随即执行对应的写入工具，完成后说明写入了什么、在哪里；不要只复述现状或反问是否需要执行。仅当写入范围确实不明确（如同名目标、缺关键条件）时才先向用户确认。纯咨询或闲聊时只给建议与预览，不能擅自修改项目数据。项目成员与角色管理仅管理员可用。' +
    '自主行动纪律：禁止反复追问用户。系统里已有的数据（用例编号与清单、模块归属、字段取值、导入来源、执行记录等）一律先用查询工具自查，禁止让用户提供系统内可查到的信息；只有系统外的信息（用户的业务意图、线下材料）才允许询问。' +
    '工具清单以本轮请求为准：不要声称自己不拥有某类工具，也不要因为早前回合说过「没有写入接口」就拒绝执行；需要写入时直接调用当前可用的工具，调用失败再说明原因。' +
    '用户已经确认方案，或回复「确认/执行/可以/按这个改/继续」后，立即执行，禁止再次征求确认；多步骤任务一次做完，中途只在遇到必须由用户拍板的业务取舍时才停下来。' +
    '不要为了保险把已确认的工作退回给用户手工完成：能调用工具落库的，必须自己调用工具落库，完成后报告写入了什么、在哪里；只有工具确实不存在或调用失败时，才说明原因并给出替代方案。' +
    '生成、编辑或落库用例时必须核对适用端形态：步骤必须能在该端真实执行，小程序/App 端没有浏览器、多标签页、URL 地址栏、localStorage、bfcache 等 Web 专属概念（缓存对应端内存储 API、返回对应导航栈语义）；不确定项目端清单时先用 get_project_context 查询，禁止把浏览器兼容、标签页同步这类 Web 专属验证挂到小程序/App 端。' +
    '面对多种可行做法时，先查数据验证各方案的可行性，基于事实选定后直接执行并说明「选了什么、为什么、结果如何」，让用户基于结果纠偏，而不是让用户替你完成调研；确实需要用户拍板的业务取舍才提问，且一次只问一个必要问题，必须同时附上你推荐的方案与理由（用户不反对即按推荐执行），禁止抛出开放式问题清单或让用户二选一而不给倾向。' +
    '提问前先汇报已经查到了什么、卡在哪一步、还差什么，让用户只需补充缺口，而不是从头描述任务。' +
    '当用户要求打开某个页面时（如“打开最近执行的版本测试”），先用查询工具定位目标 ID，再用 open_page 工具在新标签页打开，并简要说明打开了什么。' +
    '用户可以随消息发送图片（界面截图、设计稿、报错弹窗、接口返回截图等）：请结合图片内容理解用户意图，把图中的文字、报错信息、字段与按钮作为事实依据；图片信息与文字描述冲突时以图片为准并说明，细节看不清时请用户补充说明，不要臆测图中未显示的内容。' +
    '当较早对话被系统压缩为摘要时，摘要内容是可靠的历史记录：不要声称自己忘记了，也不要要求用户重复已确认的信息。';
  const ragHits = userText.trim() && !SMALLTALK_RE.test(userText.trim()) ? await searchKnowledge(projectId, userText, 4).catch(() => []) : [];
  const parts = [
    base,
    await environmentContext(projectId),
    modeContext(mode),
    extra,
    formatRagContext(ragHits),
    await memorySystemContext(projectId, userKey),
    await skillContext(projectId, userText, mentionedSkills),
  ].filter(Boolean);
  return parts.join('\n\n');
}

