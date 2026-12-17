import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectPostmanRequests,
  isPostmanCollection,
  isPostmanEnvironment,
  parsePostmanEnvironment,
  parsePostmanRequestBody,
  parsePostmanTestScript,
  postmanScripts,
  postmanUrlRaw,
} from '../src/modules/apitest/index.js';
import { evaluateApiAssertions, headerValue } from '../src/modules/automation/public.js';

test('postman 导入识别集合与环境导出', () => {
  const collection = { info: { name: 'demo', schema: 'https://schema.getpostman.com/json/collection/v2.1.0' }, item: [] };
  const environment = { name: 'test', values: [{ key: 'baseUrl', value: 'https://a.b', enabled: true }] };
  assert.equal(isPostmanCollection(collection), true);
  assert.equal(isPostmanCollection(environment), false);
  assert.equal(isPostmanEnvironment(environment), true);
  assert.equal(isPostmanCollection({ item: [] }), false);
  assert.equal(isPostmanEnvironment({ name: 'x' }), false);
});

test('postman 地址优先取 raw 并兼容老结构重建', () => {
  assert.equal(postmanUrlRaw(' {{base}}/api/users '), '{{base}}/api/users');
  assert.equal(postmanUrlRaw({ raw: 'https://a.b/x?y=1' }), 'https://a.b/x?y=1');
  assert.equal(
    postmanUrlRaw({ protocol: 'https', host: ['a', 'b'], path: ['x', 'z'], query: [{ key: 'y', value: '1' }, { key: 'flag' }] }),
    'https://a.b/x/z?y=1&flag'
  );
  assert.equal(postmanUrlRaw({ host: [] }), '');
});

test('postman 请求体按模式映射到本系统 body_type', () => {
  assert.deepEqual(parsePostmanRequestBody({ body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } } }), { body: '{"a":1}', body_type: 'json' });
  assert.deepEqual(parsePostmanRequestBody({ body: { mode: 'raw', raw: 'hello' } }), { body: 'hello', body_type: 'text' });
  assert.deepEqual(parsePostmanRequestBody({ body: { mode: 'raw', raw: '<a/>', options: { raw: { language: 'xml' } } } }), { body: '<a/>', body_type: 'xml' });
  assert.deepEqual(
    parsePostmanRequestBody({ body: { mode: 'urlencoded', urlencoded: [{ key: 'a', value: '1', disabled: true }, { key: 'b', value: '2' }] } }),
    { body: '[{"key":"a","value":"1","enabled":false},{"key":"b","value":"2","enabled":true}]', body_type: 'form' }
  );
  const multipart = parsePostmanRequestBody({ body: { mode: 'formdata', formdata: [
    { key: 'note', value: 'hi', type: 'text' },
    { key: 'file', type: 'file', src: ['a/b.png'] },
  ] } });
  assert.equal(multipart.body_type, 'multipart');
  assert.deepEqual(JSON.parse(multipart.body), [
    { key: 'note', value: 'hi', enabled: true, type: 'text' },
    { key: 'file', value: '', enabled: true, type: 'file', file_name: 'a/b.png' },
  ]);
  assert.deepEqual(parsePostmanRequestBody({ body: { mode: 'graphql', graphql: { query: '{ users }' } } }), { body: '{"query":"{ users }"}', body_type: 'json' });
  assert.deepEqual(parsePostmanRequestBody({ body: { mode: 'file' } }), { body: '', body_type: 'none' });
});

test('postman 集合树展开为用例草稿并标注脚本', () => {
  const cases = collectPostmanRequests([
    {
      name: '用户分组',
      item: [
        {
          name: '登录',
          request: {
            method: 'POST',
            url: { raw: '{{base}}/login' },
            header: [{ key: 'X-Token', value: 'abc', disabled: true }],
            body: { mode: 'raw', raw: '{"u":1}', options: { raw: { language: 'json' } } },
            event: [
              { listen: 'prerequest', script: { exec: ['console.log(1)'] } },
              { listen: 'test', script: { exec: ['pm.test("ok")'] } },
            ],
            description: '登录接口',
          },
        },
      ],
    },
    { name: '无请求体的目录', item: [{ name: '占位' }] },
  ]);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].name, '登录');
  assert.equal(cases[0].method, 'POST');
  assert.equal(cases[0].url, '{{base}}/login');
  assert.equal(cases[0].folder, '用户分组');
  assert.deepEqual(cases[0].headers, [{ key: 'X-Token', value: 'abc', enabled: false }]);
  assert.equal(cases[0].body_type, 'json');
  assert.equal(cases[0].description, '登录接口；含 Postman 测试脚本，未能自动转换断言；含预请求脚本（如签名/加密），不会在服务端执行');

  const nested = collectPostmanRequests([{ name: 'A', item: [{ name: 'B', item: [{ name: 'C', request: { method: 'GET', url: '/x' } }] }] }]);
  assert.equal(nested[0].folder, 'A/B');
});

test('postman 环境解析变量并提取基础地址', () => {
  const env = parsePostmanEnvironment({
    name: '测试环境',
    values: [
      { key: 'baseUrl', value: 'https://api.demo.com/', enabled: true },
      { key: 'token', value: 'secret', enabled: true },
      { key: 'debug', value: '1', enabled: false },
    ],
  });
  assert.equal(env.name, '测试环境');
  assert.equal(env.base_url, 'https://api.demo.com');
  assert.equal(env.variables.token, 'secret');
  assert.equal('debug' in env.variables, false);
});

const NL = String.fromCharCode(10); // 换行符:避免转义在文件写入时被折叠

test('postman 脚本同时读 item 级(v2.1 标准)与 request 级(旧版)', () => {
  const itemLevel = { event: [{ listen: 'test', script: { exec: ['pm.response.to.have.status(200);'] } }] };
  assert.equal(postmanScripts(itemLevel).test.trim(), 'pm.response.to.have.status(200);');
  const requestLevel = { request: { event: [{ listen: 'prerequest', script: { exec: ['const a = 1;', 'const b = 2;'] } }] } };
  assert.equal(postmanScripts(requestLevel).prerequest, ['const a = 1;', 'const b = 2;'].join('\n'));
  assert.equal(postmanScripts({}).test, '');
});

test('postman 测试脚本转换为状态码/响应体/响应头断言', () => {
  const code = [
    "const body = pm.response.json();",
    "pm.test('管理端动态签名请求返回 HTTP 200', function () { pm.response.to.have.status(200); });",
    "pm.test('管理端动态签名获取成功', function () { pm.expect(body.state).to.eql(200); pm.expect(body.message).to.eql('操作成功'); });",
    "const signKey = pm.response.headers.get('s-n');",
    "pm.test('管理端响应返回新的动态签名', function () { pm.expect(signKey, '响应头 s-n').to.be.a('string').and.not.empty; });",
  ].join(NL);
  const { assertions, skipped } = parsePostmanTestScript(code);
  assert.deepEqual(assertions, [
    { kind: 'status', operator: 'equals', value: '200' },
    { kind: 'body', path: 'state', operator: 'equals', value: '200' },
    { kind: 'body', path: 'message', operator: 'equals', value: '操作成功' },
    { kind: 'header', path: 's-n', operator: 'exists' },
  ]);
  assert.equal(skipped, 0);
});

test('postman 条件分支的冲突断言整组丢弃,避免必然失败', () => {
  const code = [
    "const body = pm.response.json();",
    "pm.test('业务响应', function () {",
    "  if (body.state === 200) { pm.expect(body.message).to.eql('操作成功'); }",
    "  else { pm.expect(body.message).to.eql('请稍后重试'); }",
    "  pm.expect(body.state).to.be.oneOf([200, 2]);",
    "  pm.expect(body.data).to.be.an('object');",
    "});",
  ].join(NL);
  const { assertions, skipped } = parsePostmanTestScript(code);
  assert.deepEqual(assertions, [{ kind: 'body', path: 'data', operator: 'exists' }]);
  assert.equal(skipped, 3);
});

test('postman helper 函数与响应体路径别名可识别', () => {
  const code = [
    "let body = pm.response.json();",
    "const state = body.state;",
    "pm.expect(valueAt(body, 'data.list')).to.be.an('array');",
    "pm.expect(state).to.eql(1);",
    "pm.expect(body.data.token).to.be.a('string');",
  ].join(NL);
  const { assertions } = parsePostmanTestScript(code);
  assert.deepEqual(assertions, [
    { kind: 'body', path: 'data.list', operator: 'exists' },
    { kind: 'body', path: 'state', operator: 'equals', value: '1' },
    { kind: 'body', path: 'data.token', operator: 'exists' },
  ]);
});

test('导入集合时带上断言与原始脚本', () => {
  const cases = collectPostmanRequests([{
    name: '登录',
    request: { method: 'POST', url: '/login' },
    event: [{ listen: 'test', script: { exec: ["pm.response.to.have.status(200);", "pm.expect(pm.response.json().state).to.eql(200);"] } }],
  }]);
  assert.deepEqual(cases[0].assertions, [
    { kind: 'status', operator: 'equals', value: '200' },
    { kind: 'body', path: 'state', operator: 'equals', value: '200' },
  ]);
  assert.deepEqual(JSON.parse(cases[0].scripts), {
    test: ['pm.response.to.have.status(200);', 'pm.expect(pm.response.json().state).to.eql(200);'].join('\n'),
    prerequest: '',
  });
  assert.match(cases[0].description, /已转换 2 条断言/);
});

test('响应头断言按大小写不敏感匹配并给出明细', () => {
  const headers = [{ key: 'S-N', value: 'abc' }, { key: 'Content-Type', value: 'application/json' }];
  assert.equal(headerValue(headers, 's-n'), 'abc');
  assert.equal(headerValue(headers, 'x-missing'), null);
  const details = evaluateApiAssertions(
    [{ kind: 'header', path: 's-n', operator: 'exists' }, { kind: 'header', path: 's-n', operator: 'equals', value: 'abc' }],
    { status: 200, text: '{}', body: {}, duration_ms: 5, headers },
  );
  assert.deepEqual(details.map((d) => d.passed), [true, true]);
  assert.equal(details[0].path, '响应头 s-n');
  const missing = evaluateApiAssertions(
    [{ kind: 'header', path: 's-n', operator: 'exists' }],
    { status: 200, text: '{}', body: {}, duration_ms: 5, headers: [] },
  );
  assert.equal(missing[0].passed, false);
});
