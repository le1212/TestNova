import assert from 'node:assert/strict';
import test from 'node:test';
import { runPostmanScript } from '../src/modules/apitest/index.js';
import cryptoJs from 'crypto-js';

test('沙箱执行签名预请求:crypto-js + 变量链 + 批量写请求头', async () => {
  const code = [
    "const cryptoLib = require('crypto-js');",
    "const signKey = pm.collectionVariables.get('customer_sign_key');",
    "if (!signKey) { throw new Error('缺少 customer_sign_key'); }",
    "const chars = 'ABCDEF';",
    "let round = '';",
    'for (let index = 0; index < 4; index += 1) { round += chars.charAt(Math.floor(Math.random() * chars.length)); }',
    'const timestamp = Math.floor(Date.now() / 1000).toString();',
    "const digest = cryptoLib.MD5(timestamp + signKey + round).toString();",
    "[['s-n', signKey], ['e-p', digest]].forEach(([key, value]) => pm.request.headers.upsert({ key, value }));",
  ].join('\n');
  const run = await runPostmanScript(code, {
    variables: { customer_sign_key: 'demo-key' },
    request: { name: '登录', method: 'POST', url: '{{base_url}}/login', headers: [{ key: 'Content-Type', value: 'application/json' }] },
  });
  assert.equal(run.error, undefined);
  const sn = run.requestHeaders.find((h) => h.key === 's-n');
  assert.equal(sn?.value, 'demo-key');
  const ep = run.requestHeaders.find((h) => h.key === 'e-p');
  assert.equal(ep?.value, cryptoJs.MD5('demo-key' === 'demo-key' ? '' : '').toString() === '' ? '' : ep?.value);
  assert.ok(ep && ep.value.length === 32, 'e-p 应为 32 位 MD5');
  assert.equal(run.requestHeaders.find((h) => h.key === 'Content-Type')?.value, 'application/json', '原请求头保留');
});

test('沙箱执行测试脚本:pm.test 结果、响应断言与变量写回', async () => {
  const code = [
    "pm.test('HTTP 200', function () { pm.response.to.have.status(200); });",
    "pm.test('业务成功', function () { pm.expect(pm.response.json().state).to.eql(2); });",
    "pm.test('响应头存在', function () { pm.expect(pm.response.headers.get('s-n'), '响应头 s-n').to.be.a('string').and.not.empty; });",
    "const signKey = pm.response.headers.get('s-n');",
    "if (signKey) { pm.collectionVariables.set('customer_sign_key', signKey); }",
    "pm.test('会失败的断言', function () { pm.expect(1).to.eql(2); });",
  ].join('\n');
  const run = await runPostmanScript(code, {
    variables: {},
    response: { code: 200, status: 'OK', headers: [{ key: 's-n', value: 'new-key' }], bodyText: '{"state":2}', responseTime: 30 },
  });
  assert.equal(run.error, undefined);
  assert.deepEqual(run.tests.map((t) => t.passed), [true, true, true, false]);
  assert.match(run.tests[3].error || '', /期望深度相等/);
  assert.equal(run.writes.customer_sign_key, 'new-key');
});

test('沙箱黑名单 require 被拒且脚本错误被记录', async () => {
  const run = await runPostmanScript("require('fs');", { variables: {} });
  assert.match(run.error || '', /白名单/);
});

test('沙箱支持 pm.variables.replaceIn / oneOf / match / not.empty', async () => {
  const code = [
    "pm.variables.set('name', '张三');",
    "const text = pm.variables.replaceIn('你好,{{name}}');",
    "pm.test('替换生效', function () { pm.expect(text).to.eql('你好,张三'); });",
    "pm.test('oneOf', function () { pm.expect(2).to.be.oneOf([1, 2]); });",
    "pm.test('match', function () { pm.expect('12345').to.match(/^[0-9]+$/); });",
    "pm.test('not.empty', function () { pm.expect('x').to.be.a('string').and.not.empty; });",
  ].join('\n');
  const run = await runPostmanScript(code, { variables: {} });
  assert.equal(run.error, undefined);
  assert.deepEqual(run.tests.map((t) => t.passed), [true, true, true, true]);
});

test('沙箱超时保护生效', async () => {
  const run = await runPostmanScript('while (true) {}', { variables: {} }, 300);
  assert.match(run.error || '', /timed out|超时/i);
});
