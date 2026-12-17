/**
 * POST /api/ai/chat 流式分支回归：SSE 接管原始响应前必须显式返回 200。
 *
 * 回归背景（2026-12-10 生产故障）：Koa 默认状态 404 在 flushHeaders() 时被发出，
 * 前端 fetch 检查 !res.ok 丢弃整轮回复，表现为「AI 所有功能不可用」。
 * 该分支在 ctx.respond=false 之后，只有 HTTP 层测试能锁住。
 * 测试环境未配置 AI Key：runChat 立即抛 AiError，SSE 先吐 error 事件再收尾，
 * 不依赖真实模型，只断言 HTTP 状态码与 SSE 头。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-ai-chat-sse-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { aiRouter } = await import('../src/modules/ai/routes.js');
const { signToken } = await import('../src/auth.js');
const { startTestServer } = await import('./helpers/testServer.js');

const admin = db.prepare(
  `SELECT id, username, display_name, role, session_version FROM users WHERE username = 'admin'`,
).get() as any;
assert.ok(admin, '种子数据必须包含 admin');
const adminToken = signToken({
  id: admin.id,
  username: admin.username,
  display_name: admin.display_name,
  role: admin.role,
  session_version: admin.session_version || 1,
});

const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES (?, ?)`)
  .run('AI 流式测试项目', 'SSE').lastInsertRowid);

const { baseUrl, close } = await startTestServer([aiRouter]);
after(close);

function chat(init: { body: unknown; token?: string }): Promise<Response> {
  return fetch(`${baseUrl}/api/ai/chat`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${init.token ?? adminToken}`,
    },
    body: JSON.stringify(init.body),
  });
}

test('流式 /api/ai/chat：显式 200 + SSE 头 + 可读到事件流', async () => {
  const response = await chat({
    body: { project_id: projectId, messages: [{ role: 'user', content: '你好' }] },
  });
  // 核心断言：不能被 Koa 默认 404 覆盖
  assert.equal(response.status, 200);
  assert.match(String(response.headers.get('content-type')), /text\/event-stream/);
  const text = await response.text();
  // 未配置 AI Key 时走 error 事件收尾；无论如何流里必须有 SSE data 帧
  assert.match(text, /^data: \{/m);
});

test('流式 /api/ai/chat：缺消息或项目 ID 在进入 SSE 前返回 400', async () => {
  const noMessages = await chat({ body: { project_id: projectId, messages: [] } });
  assert.equal(noMessages.status, 400);
  assert.deepEqual(await noMessages.json(), { error: '缺少对话消息' });

  const noProject = await chat({ body: { messages: [{ role: 'user', content: '你好' }] } });
  assert.equal(noProject.status, 400);
});

test('流式 /api/ai/chat：未带 token 返回 401 且不进入 SSE', async () => {
  const response = await fetch(`${baseUrl}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project_id: projectId, messages: [{ role: 'user', content: '你好' }] }),
  });
  assert.equal(response.status, 401);
});
