import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeScenarioSource, normalizePlaywrightScript, formatScenarioStep } from '../src/modules/automation/index.js';
import { resolveAutomationUrl } from '../src/modules/automation/public.js';

test('steps source validates the action whitelist and required fields', () => {
  const ok = normalizeScenarioSource('steps', JSON.stringify([{ action: 'goto', value: '{{BASE_URL}}/login' }, { action: 'press', selector: '#kw', value: 'Enter' }]));
  assert.equal(ok.error, undefined);
  assert.ok(ok.source!.includes('\n'));

  assert.match(normalizeScenarioSource('steps', '[]').error || '', /至少需要/);
  assert.match(normalizeScenarioSource('steps', '[{"action":"hack","selector":"#x"}]').error || '', /不受支持/);
  assert.match(normalizeScenarioSource('steps', '[{"action":"click"}]').error || '', /缺少/);
  assert.match(normalizeScenarioSource('steps', '[{"action":"fill","selector":"#u","value":"  "}]').error || '', /缺少/);
  assert.match(normalizeScenarioSource('steps', 'not-json').error || '', /有效 JSON/);
});

test('script source keeps the sandbox rules and codegen wrapping from the legacy engine', () => {
  const normalized = normalizePlaywrightScript(`import { test, expect } from '@playwright/test';\ntest('login', async ({ page }) => {\n  await page.goto('/login');\n});`);
  assert.equal(normalized.format, 'codegen');
  assert.match(normalized.source, /export default async function/);

  assert.match(normalizePlaywrightScript(`export default async function () { require('fs'); }`).error || '', /不允许/);
  assert.match(normalizePlaywrightScript(`import fs from 'other'; export default async function () {}`).error || '', /导入外部模块/);
  assert.match(normalizePlaywrightScript('const value = 1').error || '', /default async function/);

  const viaScenario = normalizeScenarioSource('script', 'export default async function (page) { await page.goto("/"); }');
  assert.equal(viaScenario.error, undefined);
  assert.match(viaScenario.source!, /export default async function/);
});

test('api source requires steps with method and url', () => {
  const ok = normalizeScenarioSource('api', JSON.stringify({ steps: [{ name: '查询', method: 'GET', url: '{{BASE_URL}}/api/users', headers: [], body: '', body_type: 'none', assertions: [] }] }));
  assert.equal(ok.error, undefined);

  assert.match(normalizeScenarioSource('api', '{"steps":[]}').error || '', /至少需要/);
  assert.match(normalizeScenarioSource('api', '{"steps":[{"method":"TRACE","url":"/x"}]}').error || '', /不支持/);
  assert.match(normalizeScenarioSource('api', '{"steps":[{"method":"GET"}]}').error || '', /缺少 URL/);
});

test('scenario step labels stay readable for editors and logs', () => {
  assert.equal(formatScenarioStep({ action: 'assert_text' }), '校验页面文本');
  assert.equal(formatScenarioStep({ action: 'wait', value: 800 }), '等待 800 毫秒');
  assert.equal(formatScenarioStep({ action: 'fill', note: '填写账号' }), '填写账号');
  assert.equal(formatScenarioStep({ action: 'press', value: 'Enter' }), '按键「Enter」');
});

test('relative URL resolution keeps the legacy semantics', () => {
  assert.equal(resolveAutomationUrl('/api/login', 'https://test.example.com/'), 'https://test.example.com/api/login');
  assert.equal(resolveAutomationUrl('api/login', 'https://test.example.com'), 'https://test.example.com/api/login');
  assert.equal(resolveAutomationUrl('https://other.example.com/health', 'https://test.example.com'), 'https://other.example.com/health');
  assert.throws(() => resolveAutomationUrl('/api/login', ''), /未配置基础地址/);
});
