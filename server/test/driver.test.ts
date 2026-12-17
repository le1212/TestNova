/** 驱动选择：默认 SQLite；MySQL 必须显式配置 URL；未知驱动直接报错。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveDatabaseTarget } from '../src/db/driver.js';

test('驱动选择：默认 sqlite，兼容空值', () => {
  assert.deepEqual(resolveDatabaseTarget({}), { driver: 'sqlite' });
  assert.deepEqual(resolveDatabaseTarget({ TCM_DB_DRIVER: '' }), { driver: 'sqlite' });
  assert.deepEqual(resolveDatabaseTarget({ TCM_DB_DRIVER: 'SQLite' }), { driver: 'sqlite' });
});

test('驱动选择：mysql 必须带 URL', () => {
  assert.deepEqual(
    resolveDatabaseTarget({ TCM_DB_DRIVER: 'mysql', TCM_MYSQL_URL: 'mysql://u:p@h:3306/db' }),
    { driver: 'mysql', mysqlUrl: 'mysql://u:p@h:3306/db' },
  );
  assert.throws(() => resolveDatabaseTarget({ TCM_DB_DRIVER: 'mysql' }), /TCM_MYSQL_URL/);
});

test('驱动选择：未知驱动报错', () => {
  assert.throws(() => resolveDatabaseTarget({ TCM_DB_DRIVER: 'postgres' }), /不支持的 TCM_DB_DRIVER/);
});
