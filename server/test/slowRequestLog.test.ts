/** 慢请求日志：目录创建、异步落盘与脱敏路径。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const previousCwd = process.cwd();
const workDir = mkdtempSync(join(tmpdir(), 'tcm-slow-log-'));
process.chdir(workDir);
const { appendSlowRequest, readSlowRequestStats, sanitizeUrl } = await import('../src/services/slowRequestLog.js');
const { DATA_DIR } = await import('../src/db/connection.js');

test.after(() => {
  process.chdir(previousCwd);
  // 临时目录保留到系统清理：Windows 下异步日志句柄尚未释放时强制删除会 EPERM。
});

test('慢请求日志首次落盘自动创建目录，并剥除查询参数', async () => {
  const file = join(DATA_DIR, 'logs', `slow-requests-${new Date().toLocaleDateString('sv-SE')}.log`);
  assert.equal(existsSync(file), false);
  appendSlowRequest('GET', '/api/projects?token=secret&project_id=19', 200, 1234);
  for (let i = 0; i < 100; i += 1) {
    if (existsSync(file) && readFileSync(file, 'utf8').length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const text = readFileSync(file, 'utf8');
  assert.match(text, /\/api\/projects\t200\t1234ms/);
  assert.doesNotMatch(text, /secret|project_id/);
  const stats = readSlowRequestStats(60000);
  assert.equal(stats.total, 1);
  assert.equal(stats.top[0].path, '/api/projects');
});

test('URL 脱敏保留 pathname', () => {
  assert.equal(sanitizeUrl('/api/auth/me?token=abc#x'), '/api/auth/me');
  assert.equal(sanitizeUrl('/not%20a%20url'), '/not%20a%20url');
});
