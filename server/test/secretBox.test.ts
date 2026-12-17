import assert from 'node:assert/strict';
import test from 'node:test';
import { createSecretBox, maskSecret } from '../src/lib/secretBox.js';

test('secretBox：加密后可解密，密文不包含明文，错误密钥无法解密', () => {
  const box = createSecretBox('unit-test-key');
  const ciphertext = box.encrypt('glpat-abcdefghijklmnop');
  assert.ok(ciphertext.startsWith('v1:'));
  assert.equal(ciphertext.includes('glpat-abcdefghijklmnop'), false);
  assert.equal(box.decrypt(ciphertext), 'glpat-abcdefghijklmnop');
  const other = createSecretBox('another-key');
  assert.throws(() => other.decrypt(ciphertext), /unable to authenticate|bad decrypt|密文/);
});

test('secretBox：篡改密文或格式错误会被拒绝', () => {
  const box = createSecretBox('unit-test-key');
  const ciphertext = box.encrypt('secret-value');
  const parts = ciphertext.split(':');
  parts[3] = `${parts[3].slice(0, -2)}AA`;
  assert.throws(() => box.decrypt(parts.join(':')));
  assert.throws(() => box.decrypt('not-a-ciphertext'));
});

test('maskSecret：短凭据整体隐藏，长凭据只暴露首尾', () => {
  assert.equal(maskSecret(''), '');
  assert.equal(maskSecret('short'), '****');
  assert.equal(maskSecret('glpat-1234567890abcd'), 'glpa...abcd');
});
