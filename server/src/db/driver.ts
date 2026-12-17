/**
 * 数据库驱动选择（MySQL 迁移阶段 2）。
 *
 * 默认 sqlite，保持现有生产行为不变；只有显式设置 TCM_DB_DRIVER=mysql 且提供
 * TCM_MYSQL_URL 才走 MySQL。真正切换连接还需要阶段的 routes 同步 SQL 清零，
 * 本模块只负责把"选哪个驱动"变成可测试的单一入口，供 connection.ts 接入。
 */

export type DatabaseDriver = 'sqlite' | 'mysql';

export interface DatabaseTarget {
  driver: DatabaseDriver;
  /** driver=mysql 时必有。 */
  mysqlUrl?: string;
}

export function resolveDatabaseTarget(env: NodeJS.ProcessEnv = process.env): DatabaseTarget {
  const raw = String(env.TCM_DB_DRIVER || 'sqlite').trim().toLowerCase();
  if (!raw || raw === 'sqlite') return { driver: 'sqlite' };
  if (raw === 'mysql') {
    const mysqlUrl = String(env.TCM_MYSQL_URL || '').trim();
    if (!mysqlUrl) throw new Error('TCM_DB_DRIVER=mysql 时必须设置 TCM_MYSQL_URL');
    return { driver: 'mysql', mysqlUrl };
  }
  throw new Error(`不支持的 TCM_DB_DRIVER: ${raw}（可选 sqlite | mysql）`);
}
