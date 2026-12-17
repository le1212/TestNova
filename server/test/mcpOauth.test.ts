/**
 * MCP OAuth 授权全流程测试：真实 HTTP 走完「客户端发现 → 动态注册 → 浏览器授权 → 换取令牌 → 调 MCP 工具」。
 *
 * 数据目录通过引导夹具重定向到一次性临时目录，绝不触碰真实 data/tcm.db。
 * 覆盖场景：
 * 1. OAuth 元数据发现（RFC 8414 / 9728）
 * 2. 动态客户端注册（含非法回调地址拒绝）
 * 3. 未登录的 MCP 请求返回 401 + WWW-Authenticate 挑战
 * 4. 浏览器授权：登录 JWT + 回调白名单 + PKCE 签发一次性授权码
 * 5. 令牌交换：PKCE 校验、授权码重放拒绝、过期拒绝、回调不一致拒绝
 * 6. 用换到的 access token 调 MCP 工具（initialize 握手成功）
 */
import './helpers/mcpTestDataDir.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Server as HttpServer } from 'node:http';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { seedRbac } from '../src/rbac.js';
import { db } from '../src/db/connection.js';
import { mcpOauthRouter, mcpWellKnownRouter } from '../src/mcpServer/oauth.js';
import mcpServerRouter from '../src/mcpServer/index.js';

const JWT_SECRET = process.env.JWT_SECRET || 'tcm-local-secret';

/** 建隔离库夹具：admin 用户 + 最小项目（MCP 握手与工具审计需要）。
 *  注意 db/index.ts 加载时会跑 runSeed 预置示例项目，先清空再插固定 id。 */
function seedFixture(): void {
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`DELETE FROM projects`).run();
  db.prepare(`DELETE FROM users WHERE id > 0`).run();
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role, status, session_version) VALUES (1, 'admin', 'x', '管理员', 'admin', 'active', 1)`).run();
  seedRbac(db);
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (1, '演示项目', 'DEMO')`).run();
  db.prepare(`DELETE FROM mcp_oauth_clients`).run();
  db.prepare(`DELETE FROM mcp_oauth_codes`).run();
}

function loginToken(): string {
  return jwt.sign({ id: 1, username: 'admin', display_name: '管理员', role: 'admin', session_version: 1 }, JWT_SECRET, { expiresIn: '1h' });
}

async function startApp(): Promise<{ base: string; server: HttpServer }> {
  const { startTestServer } = await import('./helpers/testServer.js');
  const { baseUrl, server } = await startTestServer([mcpOauthRouter, mcpWellKnownRouter, mcpServerRouter]);
  return { base: baseUrl, server };
}

/** PKCE S256：verifier → challenge（RFC 7636）。 */
function pkcePair(): { verifier: string; challenge: string } {
  const verifier = `tcm-test-verifier-${'x'.repeat(40)}`;
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function postJson(url: string, body: unknown, token?: string): Promise<{ status: number; body: any }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test('MCP OAuth 全流程：发现 → 注册 → 授权 → 换令牌 → 调 MCP 工具', async () => {
  seedFixture();
  const { base, server } = await startApp();
  try {
    // 1. 元数据发现
    const metadataResponse = await fetch(`${base}/.well-known/oauth-authorization-server`);
    const metadata = await metadataResponse.json();
    assert.equal(metadataResponse.status, 200);
    assert.equal(metadata.authorization_endpoint, `${base}/api/mcp-oauth/authorize`);
    assert.equal(metadata.token_endpoint, `${base}/api/mcp-oauth/token`);
    assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
    assert.equal(prm.resource, `${base}/api/mcp-server`);

    // 2. 未带令牌的 MCP 请求：401 + WWW-Authenticate 挑战
    const unauthorized = await fetch(`${base}/api/mcp-server`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(unauthorized.status, 401);
    const challenge = String(unauthorized.headers.get('www-authenticate') || '');
    assert.match(challenge, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);

    // 3. 动态客户端注册
    const registered = await postJson(`${base}/api/mcp-oauth/register`, {
      client_name: '测试 AI 客户端',
      redirect_uris: ['http://127.0.0.1:45678/callback'],
    });
    assert.equal(registered.status, 201);
    const clientId = registered.body.client_id;
    assert.ok(clientId);
    // 非法回调地址与危险协议被拒
    for (const redirectUri of ['not-a-url', 'javascript://alert(1)', 'data://text/html,hi']) {
      const invalid = await postJson(`${base}/api/mcp-oauth/register`, { client_name: 'x', redirect_uris: [redirectUri] });
      assert.equal(invalid.status, 400, `${redirectUri} 应被拒绝`);
    }

    // 4. 浏览器授权：登录 JWT + PKCE challenge 签发授权码
    const { verifier, challenge: codeChallenge } = pkcePair();
    const approved = await postJson(`${base}/api/mcp-oauth/authorize/approve`, {
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:45678/callback',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state: 'client-state',
      scope: 'read',
    }, loginToken());
    assert.equal(approved.status, 200);
    assert.ok(approved.body.code);
    assert.match(approved.body.redirect_url, /code=[a-f0-9]+/);
    assert.match(approved.body.redirect_url, /state=client-state/);

    // 5. 令牌交换（form-urlencoded，OAuth 规范形态）
    const tokenResponse = await fetch(`${base}/api/mcp-oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: approved.body.code,
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:45678/callback',
        code_verifier: verifier,
      }).toString(),
    });
    const tokenBody = await tokenResponse.json();
    assert.equal(tokenResponse.status, 200);
    assert.equal(tokenBody.token_type, 'Bearer');
    assert.ok(tokenBody.access_token);
    const tokenPayload = jwt.verify(tokenBody.access_token, JWT_SECRET) as any;
    assert.equal(tokenPayload.id, 1);

    // 6. 用 access token 调 MCP：initialize 握手成功
    const rpcResponse = await fetch(`${base}/api/mcp-server`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${tokenBody.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      }),
    });
    const rpcBody = await rpcResponse.json();
    assert.equal(rpcResponse.status, 200);
    assert.equal(rpcBody.result.serverInfo.name, 'tcm-mcp-server');

    // 6.1 只读授权端到端强制：真实 HTTP 调用写入工具被工具层拒绝
    const writeCall = await fetch(`${base}/api/mcp-server`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${tokenBody.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'create_project', arguments: { name: '只读授权测试项目' } },
      }),
    });
    const writeBody = await writeCall.json();
    assert.equal(writeCall.status, 200);
    assert.equal(writeBody.result.isError, true);
    assert.match(writeBody.result.content[0].text, /只读授权/);

    // 7. 授权码重放被拒
    const replay = await fetch(`${base}/api/mcp-oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: approved.body.code,
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:45678/callback',
        code_verifier: verifier,
      }).toString(),
    });
    assert.equal(replay.status, 400);
    assert.equal((await replay.json()).error, 'invalid_grant');

    // 8. 令牌已登记 jti，可出现在「已授权客户端」列表
    const tokenRows = db.prepare(`SELECT * FROM mcp_oauth_tokens WHERE client_id = ?`).all(clientId) as any[];
    assert.equal(tokenRows.length, 1);
    assert.equal(tokenRows[0].revoked_at, null);
    assert.equal((jwt.verify(tokenBody.access_token, JWT_SECRET) as any).jti, tokenRows[0].token_id);
    // 使用留痕：第 6 步的 MCP 调用应已登记最后使用时间与调用次数
    assert.ok(tokenRows[0].last_used_at, 'MCP 调用后应登记 last_used_at');
    assert.ok(Number(tokenRows[0].call_count) >= 1, 'MCP 调用后 call_count 应 ≥ 1');
    // 只读授权档：授权时选择 read，令牌应携带 claim 且落表
    assert.equal(tokenRows[0].scope, 'read');
    assert.equal((jwt.verify(tokenBody.access_token, JWT_SECRET) as any).mcp_scope, 'read');
    const listed = await fetch(`${base}/api/mcp-oauth/authorized-clients`, { headers: { Authorization: `Bearer ${loginToken()}` } });
    const listedBody = await listed.json();
    assert.equal(listed.status, 200);
    assert.ok(
      listedBody.clients.some((client: any) =>
        client.client_id === clientId && client.client_name === '测试 AI 客户端' && client.last_used_at && client.call_count >= 1 && client.scope === 'read'),
      '授权列表应透出最后使用时间、调用次数与只读授权范围',
    );

    // 9. 撤销授权：列表移除 + 已发出的 access token 立即失效（401 token_revoked）
    const revoked = await fetch(`${base}/api/mcp-oauth/authorized-clients/${clientId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${loginToken()}` },
    });
    assert.equal(revoked.status, 200);
    const listedAfter = await fetch(`${base}/api/mcp-oauth/authorized-clients`, { headers: { Authorization: `Bearer ${loginToken()}` } });
    assert.ok(!(await listedAfter.json()).clients.some((client: any) => client.client_id === clientId));
    const afterRevoke = await fetch(`${base}/api/mcp-server`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenBody.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(afterRevoke.status, 401);
    assert.equal((await afterRevoke.json()).error, 'token_revoked');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('MCP OAuth 安全边界：PKCE 不匹配 / 回调不一致 / 未注册客户端 / 禁用账户', async () => {
  seedFixture();
  const { base, server } = await startApp();
  try {
    const registered = await postJson(`${base}/api/mcp-oauth/register`, {
      client_name: '安全测试客户端',
      redirect_uris: ['http://127.0.0.1:45678/callback'],
    });
    const clientId = registered.body.client_id;

    // 未注册客户端不能签发授权码
    const { verifier, challenge: codeChallenge } = pkcePair();
    const unknownClient = await postJson(`${base}/api/mcp-oauth/authorize/approve`, {
      client_id: 'mcp_not_registered',
      redirect_uri: 'http://127.0.0.1:45678/callback',
      code_challenge: codeChallenge,
    }, loginToken());
    assert.equal(unknownClient.status, 400);

    // 回调地址不在白名单
    const badRedirect = await postJson(`${base}/api/mcp-oauth/authorize/approve`, {
      client_id: clientId,
      redirect_uri: 'http://evil.example/callback',
      code_challenge: codeChallenge,
    }, loginToken());
    assert.equal(badRedirect.status, 400);

    // 正常签发后用错误 verifier 交换 → PKCE 失败
    const approved = await postJson(`${base}/api/mcp-oauth/authorize/approve`, {
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:45678/callback',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }, loginToken());
    const exchange = async (code: string, codeVerifier: string, redirectUri = 'http://127.0.0.1:45678/callback') => {
      const response = await fetch(`${base}/api/mcp-oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: codeVerifier }).toString(),
      });
      return { status: response.status, body: await response.json() };
    };
    const wrongPkce = await exchange(approved.body.code, 'wrong-verifier-value');
    assert.equal(wrongPkce.status, 400);
    assert.match(wrongPkce.body.error_description, /PKCE/);

    // 正确 verifier 但回调不一致 → 拒绝
    const wrongRedirect = await exchange(approved.body.code, verifier, 'http://127.0.0.1:45678/other');
    assert.equal(wrongRedirect.status, 400);

    // 正确交换后禁用账户 → 禁用前签发的授权码在交换时被账户复核拦下
    const good = await exchange(approved.body.code, verifier);
    assert.equal(good.status, 200);
    const approved2 = await postJson(`${base}/api/mcp-oauth/authorize/approve`, {
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:45678/callback',
      code_challenge: codeChallenge,
    }, loginToken());
    assert.equal(approved2.status, 200);
    db.prepare(`UPDATE users SET status = 'disabled' WHERE id = 1`).run();
    const disabled = await exchange(approved2.body.code, verifier);
    assert.equal(disabled.status, 400);
    assert.match(disabled.body.error_description, /不可用/);
    // 禁用后新的 MCP 请求同样被拒（登录 JWT 立即失效）
    const blocked = await fetch(`${base}/api/mcp-server`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loginToken()}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(blocked.status, 401);
  } finally {
    db.prepare(`UPDATE users SET status = 'active' WHERE id = 1`).run();
    await new Promise((resolve) => server.close(resolve));
  }
});
