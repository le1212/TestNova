import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesGlob, matchesAnyGlob, isValidGlob, expandBraces } from '../src/services/regression/glob.js';

test('glob：** 跨目录、* 不跨目录', () => {
  assert.equal(matchesGlob('src/order/pay.ts', 'src/order/**'), true);
  assert.equal(matchesGlob('src/order/nested/pay.ts', 'src/order/**'), true);
  assert.equal(matchesGlob('src/order/pay.ts', 'src/*/pay.ts'), true);
  assert.equal(matchesGlob('src/order/nested/pay.ts', 'src/*/pay.ts'), false);
  assert.equal(matchesGlob('src/order/pay.ts', 'src/**/pay.ts'), true);
  assert.equal(matchesGlob('src/order/nested/pay.ts', 'src/**/pay.ts'), true);
});

test('glob：问号、字符类与花括号', () => {
  assert.equal(matchesGlob('src/order/pay1.ts', 'src/order/pay?.ts'), true);
  assert.equal(matchesGlob('src/order/pay12.ts', 'src/order/pay?.ts'), false);
  assert.equal(matchesGlob('src/order/pay.ts', 'src/order/[p]ay.ts'), true);
  assert.equal(matchesGlob('src/order/xay.ts', 'src/order/[!p]ay.ts'), true);
  assert.deepEqual(expandBraces('src/{order,user}/*.ts').sort(), ['src/order/*.ts', 'src/user/*.ts']);
  assert.equal(matchesGlob('src/user/profile.ts', 'src/{order,user}/*.ts'), true);
});

test('glob：空模式与非法模式不匹配，isValidGlob 拒绝空输入', () => {
  assert.equal(matchesGlob('src/order/pay.ts', ''), false);
  assert.equal(matchesGlob('src/order/pay.ts', 'src/['), false);
  assert.equal(isValidGlob('src/order/**'), true);
  assert.equal(isValidGlob(''), false);
  assert.equal(matchesAnyGlob('src/order/pay.ts', ['src/user/**', 'src/order/**']), true);
  assert.equal(matchesAnyGlob('src/order/pay.ts', []), false);
});
