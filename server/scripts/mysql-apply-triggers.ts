/**
 * 应用 MySQL 触发器（切驱动第 4 步，必须在数据迁移之后执行）。
 * 用法：TCM_MYSQL_URL=... npx tsx scripts/mysql-apply-triggers.ts
 */
import { createMysqlDatabase, openMysqlPool } from '../src/db/mysql.js';
import { applyMysqlTriggers } from '../src/db/mysqlBootstrap.js';

const uri = process.env.TCM_MYSQL_URL;
if (!uri) {
  console.error('缺少 TCM_MYSQL_URL');
  process.exit(1);
}
const pool = openMysqlPool(uri, 2);
const db = createMysqlDatabase(pool);
try {
  const applied = await applyMysqlTriggers(db);
  console.log(`[mysql-triggers] 已应用 ${applied} 个触发器`);
} finally {
  await pool.end();
}
