import assert from 'node:assert/strict';
import test from 'node:test';
import { formatNumberedList } from '../src/lib/caseText.js';

test('预期结果：多条观察点用分号挤在一行时，落库前统一编号分行', () => {
  assert.equal(
    formatNumberedList(
      '输入0保存成功，库存显示为0；输入9999999保存成功，库存显示为9999999；输入10000000无法形成有效值或被拦截提示超出0~99999999范围，页面不提交成功'
    ),
    [
      '1. 输入0保存成功，库存显示为0',
      '2. 输入9999999保存成功，库存显示为9999999',
      '3. 输入10000000无法形成有效值或被拦截提示超出0~99999999范围，页面不提交成功',
    ].join('\n')
  );
});

test('前置条件：多个条件挤在一行时同样编号分行', () => {
  assert.equal(
    formatNumberedList('存在已登录四星会员账号G；已准备375px宽度屏幕环境（真机或模拟器）'),
    '1. 存在已登录四星会员账号G\n2. 已准备375px宽度屏幕环境（真机或模拟器）'
  );
});

test('预期结果：括号内的分号属于同一观察点，不拆散完整描述', () => {
  assert.equal(
    formatNumberedList('登录成功（提示「A；B」）；跳转首页'),
    '1. 登录成功（提示「A；B」）\n2. 跳转首页'
  );
  assert.equal(
    formatNumberedList('响应体 {"code":0,"msg":"a;b"}；页面提示保存成功'),
    '1. 响应体 {"code":0,"msg":"a;b"}\n2. 页面提示保存成功'
  );
});

test('预期结果：多行 JSON 与代码块整体保留，不按行编号拆坏结构', () => {
  assert.equal(
    formatNumberedList('接口返回：\n{\n  "code": 0;\n  "msg": "ok"\n}'),
    '1. 接口返回：\n2. {\n  "code": 0;\n  "msg": "ok"\n}'
  );
  assert.equal(
    formatNumberedList('返回示例：\n```json\n{"a":"x;y"}\n```\n页面提示成功'),
    '1. 返回示例：\n2. ```json\n{"a":"x;y"}\n```\n3. 页面提示成功'
  );
});

test('预期结果：行内序号与已分行的裸条目都重排为统一编号', () => {
  assert.equal(formatNumberedList('1. 保存成功 2. 列表刷新'), '1. 保存成功\n2. 列表刷新');
  assert.equal(formatNumberedList('1. 保存成功\n2. 列表刷新'), '1. 保存成功\n2. 列表刷新');
  assert.equal(formatNumberedList('保存成功\n列表刷新'), '1. 保存成功\n2. 列表刷新');
  assert.equal(formatNumberedList('- 保存成功\n- 列表刷新'), '1. 保存成功\n2. 列表刷新');
  assert.equal(formatNumberedList('① 保存成功；② 列表刷新'), '1. 保存成功\n2. 列表刷新');
});

test('预期结果：小数、版本号不被误判为行内序号', () => {
  assert.equal(formatNumberedList('价格显示 1.5 元；库存显示 0'), '1. 价格显示 1.5 元\n2. 库存显示 0');
  assert.equal(formatNumberedList('1.5 元为最低价'), '1.5 元为最低价');
});

test('预期结果：单观察点保持单行，不加无意义序号', () => {
  assert.equal(formatNumberedList('保存成功'), '保存成功');
  assert.equal(formatNumberedList('1. 保存成功'), '保存成功');
  assert.equal(formatNumberedList(''), '');
  assert.equal(formatNumberedList(null), '');
  assert.equal(formatNumberedList(undefined), '');
});

test('预期结果：尾部分号不产生空条目，重复执行结果稳定（幂等）', () => {
  const formatted = formatNumberedList('保存成功；列表刷新；');
  assert.equal(formatted, '1. 保存成功\n2. 列表刷新');
  assert.equal(formatNumberedList(formatted), formatted);
});
