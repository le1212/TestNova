/**
 * 权限码契约测试：防止前端 can() 字面量与后端权限表漂移。
 *
 * 事实源是 server/src/rbac.ts 的 PERMISSIONS；前端只允许经 shared/lib/permissions.can()
 * 使用已声明的权限码，后端 hasPermission/requirePermission 同理。新增码必须先登记。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERMISSIONS, builtinRoles } from '../src/rbac.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const CODES = new Set(PERMISSIONS.map(([code]) => code));

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walk(full, exts, out);
    } else if (exts.includes(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

/** 收集一段源码里 `can(user, project, 'code')` 形式的权限码字面量。 */
function collectCanCodes(text: string): string[] {
  const codes: string[] = [];
  const re = /\bcan\s*\(\s*[^,()]+,\s*[^,()]+,\s*'([^']+)'/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) codes.push(match[1]);
  return codes;
}

/** 收集后端守卫函数里的权限码字面量。 */
function collectServerCodes(text: string): string[] {
  const codes: string[] = [];
  const patterns = [
    /\bhasPermission(?:Async)?\s*\(\s*[^,()]+,\s*'([^']+)'/g,
    /\brequire(?:Project)?Permission\s*\(\s*'([^']+)'/g,
    /\bguardProject(?:Access)?\s*\(\s*[^,()]+,\s*[^,()]+,\s*'([^']+)'/g,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) codes.push(match[1]);
  }
  return codes;
}

test('前端 can() 使用的权限码必须已在 rbac.PERMISSIONS 登记', () => {
  const files = walk(path.join(repoRoot, 'web', 'src'), ['.ts', '.tsx']);
  const unknown = new Map<string, string[]>();
  for (const file of files) {
    for (const code of collectCanCodes(readFileSync(file, 'utf8'))) {
      if (CODES.has(code)) continue;
      const rel = path.relative(repoRoot, file).split(path.sep).join('/');
      unknown.set(code, [...(unknown.get(code) || []), rel]);
    }
  }
  assert.deepEqual(
    [...unknown.entries()],
    [],
    `存在未登记的权限码：${[...unknown.keys()].join(', ')}`,
  );
});

test('后端 hasPermission/requirePermission 使用的权限码必须已登记', () => {
  const files = walk(path.join(repoRoot, 'server', 'src'), ['.ts']);
  const unknown = new Map<string, string[]>();
  for (const file of files) {
    for (const code of collectServerCodes(readFileSync(file, 'utf8'))) {
      if (CODES.has(code)) continue;
      const rel = path.relative(repoRoot, file).split(path.sep).join('/');
      unknown.set(code, [...(unknown.get(code) || []), rel]);
    }
  }
  assert.deepEqual(
    [...unknown.entries()],
    [],
    `存在未登记的权限码：${[...unknown.keys()].join(', ')}`,
  );
});

test('内置角色的权限必须全部来自 PERMISSIONS', () => {
  const unknown: string[] = [];
  for (const [roleCode, role] of Object.entries(builtinRoles())) {
    for (const permission of role.permissions) {
      if (!CODES.has(permission)) unknown.push(`${roleCode}:${permission}`);
    }
  }
  assert.deepEqual(unknown, [], `内置角色引用了未声明的权限码：${unknown.join(', ')}`);
});

test('项目管理员自动派生全部 project 作用域权限（新增码无需回改角色表）', () => {
  const projectCodes = PERMISSIONS.filter((entry) => entry[4] === 'project').map(([code]) => code);
  const role = builtinRoles().project_admin;
  assert.ok(role);
  for (const code of projectCodes) {
    assert.ok(role.permissions.includes(code), `project_admin 缺少 ${code}`);
  }
});

test('新增权限码必须登记等价旧码回填（防存量自定义角色失去能力）', () => {
  const source = readFileSync(path.join(repoRoot, 'server', 'src', 'rbac.ts'), 'utf8');
  const backfilled = new Set(
    [...source.matchAll(/\['([a-z_]+\.[a-z_]+)',\s*'([a-z_]+\.[a-z_]+)'\]/g)]
      .filter((match) => match[2] !== match[1] && CODES.has(match[1]))
      .map((match) => match[1]),
  );
  const newCodes = ['prototype.write', 'api_test.write', 'automation.read', 'automation.write', 'regression.write', 'annotation.write', 'performance.write'];
  for (const code of newCodes) {
    assert.ok(CODES.has(code), `新增权限码 ${code} 未在 PERMISSIONS 登记`);
    assert.ok(backfilled.has(code), `新增权限码 ${code} 缺少 PERMISSION_BACKFILL 等价旧码`);
  }
});
