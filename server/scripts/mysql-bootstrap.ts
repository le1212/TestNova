/**
 * MySQL 基线建库 CLI（阶段 2 / 切驱动第 1 步）。
 * 用法：TCM_MYSQL_URL=mysql://user:pass@host:3306/db npx tsx scripts/mysql-bootstrap.ts
 * 幂等：可在同一空库重复执行；非空库也可安全补齐缺失表/索引。
 */
import { createMysqlDatabase, openMysqlPool } from '../src/db/mysql.js';
import { ensureMysqlBaseline } from '../src/db/mysqlBootstrap.js';

const uri = process.env.TCM_MYSQL_URL;
if (!uri) {
  console.error('缺少 TCM_MYSQL_URL');
  process.exit(1);
}

const pool = openMysqlPool(uri, 2);
const db = createMysqlDatabase(pool);
try {
  const result = await ensureMysqlBaseline(db);
  console.log(
    `[mysql-bootstrap] 完成：CREATE TABLE ${result.tables}，CREATE INDEX ${result.indexes}，已存在跳过 ${result.skipped}（共 ${result.statements} 条语句）`,
  );
} finally {
  await pool.end();
}
