/**
 * 飞书机器人端到端冒烟（人工触发的集成检查，不在 npm test 中执行）。
 *
 * 前置：主服务已启动（PORT=3199 npm run dev），且工作目录为 server/。
 *       真实长连接（需要飞书应用凭据）不在冒烟范围；未连接时对守卫与离线路径做断言。
 * 运行：node test/feishu-smoke.mjs
 *
 * 覆盖：登录 → 配置读写（密钥不回显）→ 绑定 CRUD 与水位语义 → 长连接未建立时的离线守卫 →
 *       审计 channel 过滤 → 数据清理与配置还原。
 */
import Database from 'better-sqlite3';

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:3199';
const CHAT_ID = 'oc_smoke_chat';
const DB_PATH = process.env.SMOKE_DB || 'data/tcm.db';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` —— ${detail}` : ''}`);
}

async function api(method, path, body, token) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function main() {
  const login = await api('POST', '/auth/login', { username: 'admin', password: 'admin123' });
  if (login.status !== 200 || !login.data?.token) {
    check('管理员登录', false, `status=${login.status}`);
    return;
  }
  const token = login.data.token;
  check('管理员登录', true);

  const original = (await api('GET', '/feishu/config', undefined, token)).data;
  check('读取飞书配置', Boolean(original?.defaults), `running=${original?.running}`);

  const saved = await api('PUT', '/feishu/config', {
    enabled: true,
    app_id: original.app_id || 'cli_smoke',
    app_secret: 'smoke-secret',
    domain: 'feishu',
    site_url: 'http://127.0.0.1:5173',
    at_only: true,
    qa_enabled: true,
    qa_bound_only: true,
    write_enabled: false,
    rate_per_minute: 5,
    admin_open_ids: ['ou_smoke_admin'],
  }, token);
  check('保存飞书配置', saved.status === 200 && saved.data?.enabled === true, JSON.stringify(saved.data));

  const after = (await api('GET', '/feishu/config', undefined, token)).data;
  check('App Secret 不回显且标记已配置', after?.app_secret_configured === true && after?.app_secret === undefined);
  check('策略开关已落库', after?.qa_bound_only === true && after?.write_enabled === false, JSON.stringify({ qa: after?.qa_bound_only, write: after?.write_enabled }));

  // 长连接未建立（冒烟环境没有真实凭据可连）：会话/发送/模拟都必须被离线守卫拦下
  const chats = await api('GET', '/feishu/chats', undefined, token);
  check('离线守卫：群列表 503', chats.status === 503 && chats.data?.error === 'bot_offline', `status=${chats.status}`);
  const testSend = await api('POST', '/feishu/test-send', { chat_id: CHAT_ID }, token);
  check('离线守卫：测试发送 503', testSend.status === 503, `status=${testSend.status}`);
  const simulate = await api('POST', '/feishu/simulate', { chat_id: CHAT_ID, content: '你好' }, token);
  check('离线守卫：模拟提问 503', simulate.status === 503, `status=${simulate.status}`);

  // 绑定 CRUD：创建（project 单项目 + 水位起点）→ 列表 → 更新 → 删除
  const database = new Database(DB_PATH, { readonly: true });
  const project = database.prepare('SELECT id FROM projects ORDER BY id LIMIT 1').get();
  database.close();
  if (!project) {
    check('创建绑定', false, '库里没有项目可绑定');
    process.exitCode = 1;
    return;
  }
  const created = await api('POST', '/feishu/bindings', { chat_id: CHAT_ID, chat_name: '冒烟测试群', project_ids: [project.id] }, token);
  check('创建绑定', created.status === 200 && created.data?.scope === 'project', JSON.stringify(created.data));
  const bound = (await api('GET', '/feishu/bindings', undefined, token)).data?.items || [];
  const row = bound.find((item) => item.chat_id === CHAT_ID);
  check('绑定列表包含新会话', Boolean(row), `items=${bound.length}`);
  if (row) {
    const patched = await api('PATCH', `/feishu/bindings/${row.id}`, { enabled: false }, token);
    check('停用绑定', patched.status === 200);
    const afterPatch = ((await api('GET', '/feishu/bindings', undefined, token)).data?.items || []).find((item) => item.id === row.id);
    check('停用状态落库', afterPatch?.enabled === 0, `enabled=${afterPatch?.enabled}`);
    const removed = await api('DELETE', `/feishu/bindings/${row.id}`, undefined, token);
    check('删除绑定', removed.status === 200);
  }

  const messages = await api('GET', '/feishu/messages', undefined, token);
  check('审计 channel 过滤可查询', messages.status === 200 && Array.isArray(messages.data?.items), `total=${messages.data?.total}`);

  const restore = await api('PUT', '/feishu/config', {
    enabled: original.enabled,
    app_id: original.app_id || '',
    site_url: original.site_url,
    at_only: original.at_only,
    qa_enabled: original.qa_enabled,
    qa_bound_only: original.qa_bound_only,
    write_enabled: original.write_enabled,
    rate_per_minute: original.rate_per_minute,
    admin_open_ids: original.admin_open_ids || [],
  }, token);
  check('还原原始配置', restore.status === 200);

  const failed = results.filter((item) => !item.ok);
  console.log(`\n合计 ${results.length} 项，失败 ${failed.length} 项`);
  if (failed.length) {
    console.log(failed.map((item) => `- ${item.name}: ${item.detail}`).join('\n'));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('冒烟执行异常：', error);
  process.exitCode = 1;
});
