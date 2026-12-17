import './helpers/mcpTestDataDir.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatCompleteStream, extractJsonFromText, jsonCompletion, parseSseStream } from '../src/ai/client.js';
import { setSetting } from '../src/db.js';

// 测试全部 mock fetch 不访问网络；隔离库 + 假服务配置保证模型调用与用量账本都不落真实数据
setSetting('ai.base_url', 'http://127.0.0.1:9/v1');
setSetting('ai.api_key', 'test-key');
setSetting('ai.model', 'test-model');

test('extractJsonFromText accepts fenced JSON and repairs common syntax defects', () => {
  const value = extractJsonFromText('结果如下：```json\n{title: "登录", steps: ["打开页面", "提交"] ,}\n```');
  assert.deepEqual(value, { title: '登录', steps: ['打开页面', '提交'] });
});

test('extractJsonFromText returns the largest complete object in surrounding text', () => {
  const value = extractJsonFromText('前置说明 {"ignored": true} 主要结果 {"title":"支付","priority":"P1"} 结束');
  assert.deepEqual(value, { title: '支付', priority: 'P1' });
});

test('extractJsonFromText prefers the key-matching object over a longer bystander', () => {
  const text = '说明 {"padding":"很长的杂讯对象","n":1,"pad2":"再来一段凑长度"} 结果 {"points":[{"point":"x"}]}';
  assert.deepEqual(extractJsonFromText(text, ['points', 'test_points']), { points: [{ point: 'x' }] });
  // 未指定期望键时维持「最长对象」语义
  assert.deepEqual(extractJsonFromText(text), { padding: '很长的杂讯对象', n: 1, pad2: '再来一段凑长度' });
});

function sseResponse(chunks: string[], failAtEnd = false, signal?: AbortSignal): Response {
  const encoder = new TextEncoder();
  // controller.error() 会清空已入队块，因此先在微任务中投递数据，再触发错误/关闭
  const stream = new ReadableStream({
    start(controller) {
      queueMicrotask(() => {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        if (signal?.aborted) {
          controller.error(signal.reason);
          return;
        }
        if (failAtEnd) controller.error(new Error('connection reset'));
        else controller.close();
      });
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

function sseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/** 停滞流：投递初始块后既不 close 也不 error，模拟 provider 停流/链路黑洞 */
function stalledResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      if (chunks.length) {
        queueMicrotask(() => {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        });
      }
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

test('parseSseStream aborts a stalled stream with a typed retryable timeout', async () => {
  const result = await parseSseStream(stalledResponse([]), undefined, undefined, { idleTimeoutMs: 50 });

  assert.equal(result.message, null);
  assert.equal(result.aborted, false);
  assert.match(result.error?.message || '', /空闲超时/);
  assert.equal(result.retryable, true);
});

test('parseSseStream rescues complete text when the provider stalls mid-answer', async () => {
  const res = stalledResponse([sseData({ choices: [{ delta: { content: '已生成的结论' } }] })]);

  const result = await parseSseStream(res, undefined, undefined, { idleTimeoutMs: 50 });

  assert.equal(result.message?.content, '已生成的结论');
  assert.equal(result.error, undefined);
});

test('parseSseStream does not salvage a stalled tool call', async () => {
  const res = stalledResponse([
    sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_9', function: { name: 'query_cases', arguments: '{"keyword"' } }] } }] }),
  ]);

  const result = await parseSseStream(res, undefined, undefined, { idleTimeoutMs: 50 });

  assert.equal(result.message, null);
  assert.equal(result.retryable, false);
  assert.match(result.error?.message || '', /空闲超时/);
});

test('parseSseStream rescues accumulated content when the stream breaks after the answer', async () => {
  const res = sseResponse([
    sseData({ choices: [{ delta: { content: '两条需求点已追加。' } }] }),
    sseData({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
  ], true);

  const result = await parseSseStream(res);

  assert.equal(result.aborted, false);
  assert.equal(result.message?.content, '两条需求点已追加。');
  assert.equal(result.error, undefined);
});

test('parseSseStream keeps specific retryable failure when nothing useful arrived', async () => {
  const res = sseResponse([], true);

  const result = await parseSseStream(res);

  assert.equal(result.message, null);
  assert.match(result.error?.message || '', /流式响应中断/);
  assert.equal(result.retryable, true);
});

test('parseSseStream does not rescue a broken tool call', async () => {
  const res = sseResponse([
    sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'append_requirement_points', arguments: '{"requirement_id":15,' } }] } }] }),
  ], true);

  const result = await parseSseStream(res);

  assert.equal(result.message, null);
  assert.equal(result.retryable, false);
  assert.match(result.error?.message || '', /流式响应中断/);
});

test('parseSseStream treats an aborted signal as a clean stop, not an error', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const res = sseResponse([
    sseData({ choices: [{ delta: { content: '部分' } }] }),
  ], true, ctrl.signal);

  const result = await parseSseStream(res, undefined, ctrl.signal);

  assert.equal(result.aborted, true);
  assert.equal(result.message, null);
  assert.equal(result.error, undefined);
});

/** 429 限流响应：body 用网关风格 {code,message,data:{retryAfterSeconds}}，retryAfterSeconds=0 让退避零等待 */
function rateLimitResponse(): Response {
  return new Response(
    JSON.stringify({ code: 'RATE_LIMITED', message: '请求过于频繁', data: { retryAfterSeconds: 0 } }),
    { status: 429, headers: { 'content-type': 'application/json' } }
  );
}

function jsonChatResponse(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }),
    { headers: { 'content-type': 'application/json' } }
  );
}

function jsonChatResponseWithReason(content: string, finishReason: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: finishReason }] }),
    { headers: { 'content-type': 'application/json' } }
  );
}

test('jsonCompletion retries with the expected key when the object misses it', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body || '{}')));
    return jsonChatResponse(bodies.length === 1 ? '{"note":"只输出了说明文字"}' : '{"points":[{"point":"登录校验"}]}');
  }) as typeof fetch;
  try {
    const result = await jsonCompletion('提取测试点', { max_tokens: 4000, expectedKeys: ['points', 'test_points'] });
    assert.deepEqual(result, { points: [{ point: '登录校验' }] });
    assert.equal(bodies.length, 2);
    assert.match(bodies[1].messages[0].content, /"points"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('jsonCompletion escalates to a doubled budget when the output is truncated mid-JSON', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body || '{}')));
    if (bodies.length === 1) {
      // 模拟截断：外层 points 数组未闭合，括号扫描只能抢救出内层单个对象（没有 points 键）
      return jsonChatResponseWithReason('{"points":[{"point":"a","category":"功能","detail":"d"},{"point":"b"', 'length');
    }
    return jsonChatResponseWithReason('{"points":[{"point":"压缩后的完整结果"}]}', 'stop');
  }) as typeof fetch;
  try {
    const result = await jsonCompletion('提取测试点', { max_tokens: 12000, expectedKeys: ['points', 'test_points'] });
    assert.deepEqual(result, { points: [{ point: '压缩后的完整结果' }] });
    // 截断时同预算重发必然再截断：跳过"只输出 JSON"重试，直接放宽预算压缩重试
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].max_tokens, 16000);
    assert.match(bodies[1].messages[0].content, /被截断/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('jsonCompletion allowCompressRetry=false：截断直接抛错，交由调用方拆批而不是压缩详细度', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return jsonChatResponseWithReason('{"points":[{"point":"a"', 'length');
  }) as typeof fetch;
  try {
    await assert.rejects(
      () => jsonCompletion('提取测试点', { max_tokens: 12000, expectedKeys: ['points'], allowCompressRetry: false }),
      /截断/
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('jsonCompletion keeps returning a keyless object untouched when no expected keys are declared', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return jsonChatResponse('{"note":"没有期望键声明时维持原语义"}');
  }) as typeof fetch;
  try {
    const result = await jsonCompletion('任意任务', {});
    assert.deepEqual(result, { note: '没有期望键声明时维持原语义' });
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chatCompleteStream waits out rate limits and retries instead of failing', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls <= 2 ? rateLimitResponse() : jsonChatResponse('限流恢复后的回答');
  }) as typeof fetch;
  try {
    const deltas: string[] = [];
    const result = await chatCompleteStream(
      { messages: [{ role: 'user', content: 'hi' }] },
      { onDelta: (d) => { if (d.content) deltas.push(d.content); } }
    );
    assert.equal(result.error, undefined);
    assert.equal(result.message?.content, '限流恢复后的回答');
    assert.equal(calls, 3);
    assert.deepEqual(deltas, ['限流恢复后的回答']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chatCompleteStream falls back to provider defaults when thinking is mandatory', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: any[] = [];
  let calls = 0;
  globalThis.fetch = (async (_url, init) => {
    calls++;
    bodies.push(JSON.parse(String(init?.body || '{}')));
    if (bodies.length === 1) {
      return new Response(JSON.stringify({ code: 'REASONING_REQUIRED', message: '当前模型必须开启深度思考' }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return jsonChatResponse('按默认模式回答');
  }) as typeof fetch;
  try {
    const result = await chatCompleteStream({ messages: [{ role: 'user', content: 'hi' }], disableThinking: true });
    assert.equal(result.error, undefined);
    assert.equal(result.message?.content, '按默认模式回答');
    assert.equal(calls, 2);
    assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
    assert.equal(bodies[1].thinking, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chatCompleteStream surfaces a friendly message when rate limited after retries', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return rateLimitResponse();
  }) as typeof fetch;
  try {
    const result = await chatCompleteStream({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(result.message, null);
    assert.equal(calls, 3);
    assert.equal(result.retryable, true);
    assert.match(result.error?.message || '', /AI 服务限流（请求过于频繁）/);
    assert.match(result.error?.message || '', /已自动重试仍被限流/);
    assert.doesNotMatch(result.error?.message || '', /\{"code"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
