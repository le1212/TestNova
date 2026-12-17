/**
 * AI 助手侧栏（AiCaseParseDrawer）会话引擎：模块级单例，按页面上下文分段保活。
 * 刻意与 workbenchChat（AgentDock / AI 工作台）分成两个引擎：侧栏对话带页面级解析契约
 * 与回填约束，混入通用工作台会话会互相污染；两侧各自持有工作任务，
 * 恢复入口通过 getActiveParseSessionTaskId 守卫互斥接管，避免双写同一段会话。
 *
 * 会话身份 sessionKey = 解析领域:页面:实体ID:项目ID，生命周期：
 * - 同 key 打开抽屉：延续当前会话（关闭抽屉不清空，流式回合后台继续）；
 * - key 变化（切换页面/实体/项目）：上一段收尾归档（流式中断记 stopped，正常记 completed）后开新会话；
 * - 「新对话」：显式收尾当前段并清空，旧对话在 AI 工作台可经 /resume 恢复。
 */
import { createWorkTask, updateWorkTask } from '../../../entities/ai';
import { chatStream, extractOpenPageTarget, extractSkillMentions, openPageInNewTab } from './chatUtils';
import type { OpenPageTarget } from './chatUtils';
import type { ChatImageRef } from '../lib/chatImages';
import { extractCaseJson, type PastedCaseFields } from '../../../entities/case';
import { extractDefectJson, type PastedDefectFields } from '../../../entities/defect';

export interface ParseBubble {
  role: 'user' | 'assistant';
  content: string;
  images?: ChatImageRef[];
}

export interface ParseToolNote {
  name: string;
  count: number;
}

export interface ParseSessionSnapshot {
  sessionKey: string | null;
  bubbles: ParseBubble[];
  streaming: boolean;
  toolNotes: ParseToolNote[];
  parsed: PastedCaseFields | PastedDefectFields | null;
  blockedOpen: OpenPageTarget | null;
  taskId: number | null;
}

/** 会话未对齐（key 尚未就绪，如页面数据未加载）时的空视图，避免展示上一个页面的遗留会话 */
export const EMPTY_PARSE_SNAPSHOT: ParseSessionSnapshot = {
  sessionKey: null,
  bubbles: [],
  streaming: false,
  toolNotes: [],
  parsed: null,
  blockedOpen: null,
  taskId: null,
};

const CASE_FIELDS_SCHEMA = '{"title":"标题","external_id":"用例编号","priority":"P0/P1/P2/P3","type":"功能/接口/性能/兼容/安全","module_path":"一级 / 二级 / 三级","endpoints":["涉及的端名称，可多个"],"tags":["最多3个"],"precondition":"前置条件","test_data":"测试数据","steps":["每个元素一个步骤，不要自带序号"],"expected":"预期结果","remark":"备注","author":"负责人"}';

const CASE_CHAT_PROMPT = [
  '你是用例编辑页的 AI 设计助手（表单内容见系统提示的「当前页面上下文」），支持三类请求：',
  '1) 解析回填：用户粘贴或描述用例时，解析为 JSON 对象：' + CASE_FIELDS_SCHEMA,
  '2) 评审当前用例：检查完整性（前置/步骤/预期/测试数据）、可执行性、可验证性与语义重复风险，给出问题清单；需修改时输出更新后的完整 JSON。',
  '3) 设计与遗漏补充：先用 search_requirements、query_cases 检索需求与用例库，说明覆盖范围（正常/异常/边界/权限等）和遗漏点，避免与已有用例重复；然后只输出本次要回填的那一条用例 JSON，其余以清单列出，用户点名后再逐条输出。',
  '约束：结果默认以 JSON 输出、由用户点击「应用到表单」回填当前页面，不要调用 create_test_cases 写库，除非用户明确要求保存到用例库；无法识别的字段省略；原文语句不通顺时，可在不改变语义的前提下做最小限度的通顺化调整，除此以外不得增删、推断或改写任何信息；模块路径一级只能是项目已配置的端名或「公共能力」；endpoints 只能原样选取页面上下文 endpoints 列表中的端名（可多个），依据是标题/模块/正文中提到的端，列表为空或无法确定时省略该字段；非用例问题直接文字回答。',
].join('\n');

const DEFECT_FIELDS_SCHEMA = '{"title":"缺陷标题","description":"问题描述","severity":"critical/high/medium/low","priority":"P0/P1/P2/P3","defect_type":"functional/ui/performance/security/compatibility/data/other","module":"模块路径，一级 / 二级 / 三级，用 > 分隔","steps":["每个元素一个步骤，不要自带序号"],"expected":"预期结果","actual":"实际结果","precondition":"前置条件","test_data":"测试数据","environment":"环境地址或集群","os":"操作系统，如 Windows 11/macOS/iOS/Android","browser":"浏览器或客户端，如 Chrome/Edge/微信内置浏览器","device":"设备，如 桌面端/iPhone/Android 手机","build_version":"构建版本","found_in_version":"发现版本名称","assignee":"负责人姓名","verifier":"验证人姓名","labels":["标签"],"remark":"备注"}';

const DEFECT_CHAT_PROMPT = [
  '你是新建缺陷页的 AI 缺陷助手（表单内容见系统提示的「当前页面上下文」），支持两类请求：',
  '1) 解析回填：用户粘贴或描述缺陷时，解析为 JSON 对象：' + DEFECT_FIELDS_SCHEMA,
  '2) 缺陷质量检查：检查标题是否描述可观察问题、步骤是否可复现、预期结果是否可验证、严重度与优先级是否匹配影响范围，给出改进清单；需要修改时输出更新后的完整 JSON。',
  '约束：结果默认以 JSON 输出、由用户点击「应用到表单」回填当前页面，不要调用 create_defect 写库，除非用户明确要求创建缺陷；无法识别的字段省略；严重程度与类型可用中文描述，系统会自动映射枚举；原文语句不通顺时做最小限度的通顺化调整，除此以外不得增删、推断或改写任何事实；非缺陷问题直接文字回答。',
].join('\n');

const PAGE_LABELS: Record<string, string> = {
  case_new: '新建用例', case_edit: '编辑用例', cases: '用例库', requirements: '需求管理',
  collaboration: '研发协作', api_test: '接口测试', stats_reports: '统计报告', defects: '缺陷管理',
  defect_new: '新建缺陷', quality_analytics: '质量分析', automation: '自动化测试', version_detail: '版本测试',
};

// 用例/缺陷编辑页需要各自的字段 schema 与回填约束；其他页面的角色、工具与语气规则由服务端系统提示覆盖。
function chatPromptFor(page?: string, domain: 'case' | 'defect' = 'case') {
  if (domain === 'defect') return page?.startsWith('defect') ? DEFECT_CHAT_PROMPT : '';
  return page === 'case_new' || page === 'case_edit' ? CASE_CHAT_PROMPT : '';
}

let sessionKey: string | null = null;
let bubbles: ParseBubble[] = [];
let toolNotes: ParseToolNote[] = [];
let parsed: PastedCaseFields | PastedDefectFields | null = null;
let blockedOpen: OpenPageTarget | null = null;
let taskId: number | null = null;
/** 流式回合的取消控制器；非 null 即代表回合进行中（快照的 streaming 由此派生，避免双份状态） */
let abortCtrl: AbortController | null = null;
let persistQueue: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
let snapshot: ParseSessionSnapshot = EMPTY_PARSE_SNAPSHOT;

function emit() {
  snapshot = { sessionKey, bubbles: [...bubbles], streaming: abortCtrl !== null, toolNotes: [...toolNotes], parsed, blockedOpen, taskId };
  listeners.forEach((listener) => listener());
}

export function subscribeParseSession(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getParseSessionSnapshot(): ParseSessionSnapshot {
  return snapshot;
}

/** 当前被侧栏持有（可能继续写入）的工作任务 ID：工作台 / AgentDock 的恢复入口据此互斥。 */
export function getActiveParseSessionTaskId(): number | null {
  return taskId;
}

function queuePersist(task: () => Promise<unknown>) {
  persistQueue = persistQueue.then(task, task).catch(() => undefined);
}

/** 上一段会话收尾归档：只落任务状态，不改动消息（回合结束时消息已另行落库）。 */
function archiveActiveSegment(status: 'completed' | 'stopped') {
  const id = taskId;
  if (!id) return;
  queuePersist(() => updateWorkTask(id, { status }).catch(() => undefined));
}

function resetSegment() {
  bubbles = [];
  toolNotes = [];
  parsed = null;
  blockedOpen = null;
  taskId = null;
}

/** 打开抽屉/页面上下文变化时对齐会话身份：同 key 延续，不同 key 收尾旧段并开新会话。 */
export function ensureParseSession(nextKey: string): void {
  if (sessionKey === nextKey) return;
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
    archiveActiveSegment('stopped');
  } else {
    archiveActiveSegment('completed');
  }
  sessionKey = nextKey;
  resetSegment();
  emit();
}

/** 「新对话」：显式收尾当前段并清空；会话进行中返回 false（由组件提示先停止）。 */
export function startNewParseSegment(): boolean {
  if (abortCtrl) return false;
  archiveActiveSegment('completed');
  resetSegment();
  emit();
  return true;
}

export function stopParseTurn(): void {
  abortCtrl?.abort();
}

export function clearParseBlockedOpen(): void {
  if (!blockedOpen) return;
  blockedOpen = null;
  emit();
}

/** /resume 恢复历史会话：上一段先收尾，再接管该任务与消息；会话进行中返回 false（由组件提示）。 */
export function adoptParseTask(id: number, msgs: ParseBubble[]): boolean {
  if (abortCtrl) return false;
  archiveActiveSegment('completed');
  resetSegment();
  taskId = id;
  bubbles = msgs;
  emit();
  return true;
}

/** 发送一条消息：无任务时创建归档任务，回合结束后落库消息；图片可单独成条（无文字）。 */
export async function sendParseMessage(opts: {
  projectId: number;
  text: string;
  images: ChatImageRef[];
  pageContext?: Record<string, unknown>;
  domain: 'case' | 'defect';
}): Promise<void> {
  const trimmed = opts.text.trim();
  if ((!trimmed && !opts.images.length) || abortCtrl) return;
  const pageKey = String(opts.pageContext?.page || '');
  const history: ParseBubble[] = [...bubbles, { role: 'user', content: trimmed, images: opts.images.length ? opts.images : undefined }];
  // 首条消息仅在用例/缺陷编辑页附带各自的解析契约；其他页面直接发送原文。
  const prompt = history.length === 1 && trimmed ? chatPromptFor(pageKey, opts.domain) : '';
  const outgoing = prompt ? `${prompt}\n\n【用户输入】\n${trimmed}` : trimmed;
  bubbles = [...history, { role: 'assistant', content: '' }];
  toolNotes = [];
  parsed = null;
  const ctrl = new AbortController();
  abortCtrl = ctrl;
  emit();
  if (!taskId) {
    try {
      const { data } = await createWorkTask({
        project_id: opts.projectId,
        title: `${PAGE_LABELS[pageKey] || '对话'}：${(trimmed || `图片分析（${opts.images.length} 张）`).slice(0, 60)}`,
        mode: 'copilot',
      });
      taskId = Number(data.id);
      emit();
    } catch { /* 历史归档失败不影响对话 */ }
  }
  let reply = '';
  const syncReply = () => {
    bubbles = [...bubbles.slice(0, -1), { role: 'assistant', content: reply }];
  };
  const appendReply = (extra: string) => {
    reply += extra;
    syncReply();
  };
  try {
    await chatStream({
      project_id: opts.projectId,
      task_id: taskId ?? undefined,
      // 解析会话没有审批卡片：高危工具直接拒绝，避免等待超时卡住解析流程
      approval_client: 'none',
      // 图片只传附件 ID，服务端校验归属后再转多模态
      messages: [
        ...history.map((item) => ({ role: item.role, content: item.content, images: item.images?.map((image) => ({ id: image.id })) })),
        { role: 'user', content: outgoing, images: opts.images.map((image) => ({ id: image.id })) },
      ],
      page_context: opts.pageContext,
      skills: extractSkillMentions(outgoing),
      signal: ctrl.signal,
      onEvent: (event: any) => {
        if (event.type === 'text_delta') {
          appendReply(event.delta || '');
          emit();
          return;
        }
        if (event.type === 'done') {
          reply = [...(event.messages || [])].reverse().find((item: any) => item?.role === 'assistant')?.content || reply;
          syncReply();
          parsed = opts.domain === 'defect' ? extractDefectJson(reply) : extractCaseJson(reply);
          emit();
          return;
        }
        if (event.type === 'error') appendReply(`\n⚠️ ${event.message || 'AI 调用失败'}`);
        if (event.type === 'tool_result' && event.name === 'open_page' && !event.is_error) {
          // Agent 的打开动作：在浏览器新标签页中打开目标页面
          const target = extractOpenPageTarget(event.output);
          if (target && openPageInNewTab(target)) blockedOpen = target;
        }
        if (event.type === 'tool_result') {
          // 工具完成即从「正在调用」清单递减，避免指示行在结果到达后仍滞留整轮
          toolNotes = toolNotes
            .map((note) => note.name === event.name ? { ...note, count: note.count - 1 } : note)
            .filter((note) => note.count > 0);
        }
        if (event.type === 'tool_start') {
          // 同一工具被连续调用时聚合计数，避免逐条刷屏
          const existing = toolNotes.find((note) => note.name === event.name);
          toolNotes = existing
            ? toolNotes.map((note) => note.name === event.name ? { ...note, count: note.count + 1 } : note)
            : [...toolNotes, { name: event.name || '', count: 1 }];
        }
        emit();
      },
    });
  } catch (error: any) {
    if (error?.name !== 'AbortError') appendReply(`\n⚠️ ${error?.message || 'AI 调用失败'}`);
  } finally {
    abortCtrl = null;
    toolNotes = [];
    emit();
    const currentTaskId = taskId;
    if (currentTaskId) {
      const messages = [...history.map((item) => ({ role: item.role, content: item.content, images: item.images })), { role: 'assistant', content: reply }];
      queuePersist(() => updateWorkTask(currentTaskId, { messages }).catch(() => undefined));
    }
  }
}
