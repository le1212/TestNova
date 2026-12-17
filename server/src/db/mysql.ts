/**
 * MySQL 适配层（MySQL 迁移阶段 2 的驱动落点，当前未接入默认连接）。
 *
 * 契约与 `async.ts` 的 AsyncDatabase 完全一致：业务代码切驱动时只替换工厂，
 * 不改调用点。
 *
 * 必须保留的语义（与 SQLite 适配层对齐，切换时逐条验收）：
 * - 占位符统一 `?`，参数绑定不拼接 SQL；
 * - `run().changes` 按「匹配行数」口径（SQLite 的 changes 语义）。连接池必须开启
 *   FOUND_ROWS，否则「把字段更新为同值」返回 0，调用方的 `if (!changes) throw
 *   not_found` 会误报；
 * - `run().lastInsertRowid` 仅 INSERT 后有值，其余语句为 0。upsert 冲突更新路径
 *   禁止回查该值（AGENTS.md 的 lastInsertRowid 禁令在 MySQL 下同样成立）；
 * - DATETIME 按字符串返回（dateStrings），避免 Date 对象进入现有字符串比较链路；
 * - 事务内查询复用同一连接（AsyncLocalStorage），事务外查询走连接池，天然隔离；
 * - 禁止嵌套事务（与 SQLite 适配层同一条错误）。
 *
 * 方言差异不在此层处理：ON CONFLICT / RETURNING / json_each 等 SQL 改写属于
 * 阶段 2 的方言迁移。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createPool } from 'mysql2/promise';
import type { AsyncDatabase, AsyncQueryable, RunResult, SqlParam } from './async.js';
import { translateSqliteSql, type SqliteStatementKind } from './mysqlDialect.js';

export interface MysqlExecutor {
  execute(sql: string, params?: readonly SqlParam[]): Promise<[unknown, unknown]>;
  /** 非预处理通道：DROP/CREATE TRIGGER 等语句不支持 prepared 协议。 */
  query(sql: string): Promise<[unknown, unknown]>;
}

export interface MysqlConnection extends MysqlExecutor {
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

export interface MysqlPool extends MysqlExecutor {
  getConnection(): Promise<MysqlConnection>;
  end(): Promise<void>;
}

/**
 * 统一连接池配置：默认值即迁移验收口径，调用点不要各自覆盖。
 * `uri` 形如 `mysql://user:pass@host:3306/db`。
 */
export function openMysqlPool(uri: string, connectionLimit = 10): MysqlPool {
  const pool = createPool({
    uri,
    waitForConnections: true,
    connectionLimit,
    // 连接建立必须有上限：网络故障时不能把请求无限挂到前端 30s 超时。
    connectTimeout: 5000,
    // 长连接避免高频建连，并定期保活；空闲连接保留一半后释放，降低夜间/周末资源占用。
    // 注意 mysql2 仅在 maxIdle < connectionLimit 时才启动空闲回收定时器（base/pool.js），
    // 两者相等会让 idleTimeout 变成无效配置。
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    maxIdle: Math.max(1, Math.floor(connectionLimit / 2)),
    idleTimeout: 60000,
    // 池耗尽时快速失败，不无限排队；由调用方重试或返回可行动的失败提示。
    queueLimit: 50,
    charset: 'utf8mb4',
    dateStrings: true,
    decimalNumbers: true,
    flags: ['FOUND_ROWS'],
  });
  // SQLite 用 || 做字符串拼接；MySQL 默认把 || 当逻辑或，按会话开启 PIPES_AS_CONCAT。
  pool.on('connection', (connection) => {
    connection.query("SET SESSION sql_mode = CONCAT(@@SESSION.sql_mode, ',PIPES_AS_CONCAT')");
  });
  return pool as unknown as MysqlPool;
}

interface MysqlResultHeader {
  affectedRows?: number;
  insertId?: number;
}

export interface MysqlDatabase extends AsyncDatabase {
  /** 非预处理 DDL（触发器/存储过程等）；普通业务 SQL 请用 run/all/get。 */
  runDdl(sql: string): Promise<void>;
}

class MysqlAsyncDatabase implements MysqlDatabase {
  private readonly connection = new AsyncLocalStorage<MysqlConnection>();
  private readonly translate: boolean;

  constructor(private readonly pool: MysqlPool, options: { translateSqliteDialect?: boolean } = {}) {
    this.translate = options.translateSqliteDialect !== false;
  }

  private prepare(sql: string): { sql: string; kind: SqliteStatementKind } {
    if (!this.translate) return { sql, kind: 'plain' };
    return translateSqliteSql(sql);
  }

  private executor(): MysqlExecutor {
    return this.connection.getStore() ?? this.pool;
  }

  async get<T>(sql: string, params: readonly SqlParam[] = []): Promise<T | undefined> {
    const [rows] = await this.executor().execute(this.prepare(sql).sql, params);
    return Array.isArray(rows) ? (rows[0] as T | undefined) : undefined;
  }

  async all<T>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
    const [rows] = await this.executor().execute(this.prepare(sql).sql, params);
    return Array.isArray(rows) ? (rows as T[]) : [];
  }

  async run(sql: string, params: readonly SqlParam[] = []): Promise<RunResult> {
    const translated = this.prepare(sql);
    const [result] = await this.executor().execute(translated.sql, params);
    const header = (Array.isArray(result) ? undefined : result) as MysqlResultHeader | undefined;
    let changes = Number(header?.affectedRows ?? 0);
    // MySQL ODKU：0=冲突但未变更，2=冲突更新；SQLite 的 changes 统一为 1。
    // 多行 upsert 的 affectedRows 无法精确还原，保持原值（调用方应按业务键回查）。
    if (translated.kind === 'upsert' && (changes === 0 || changes === 2)) changes = 1;
    return {
      changes,
      lastInsertRowid: Number(header?.insertId ?? 0),
    };
  }

  async runDdl(sql: string): Promise<void> {
    await this.executor().query(sql);
  }

  async tx<T>(fn: (tx: AsyncQueryable) => Promise<T>): Promise<T> {
    if (this.connection.getStore()) {
      throw new Error('不支持嵌套事务：请在同一个 tx 回调里完成全部写操作');
    }
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await this.connection.run(connection, () => fn(this));
      await connection.commit();
      return result;
    } catch (error) {
      // COMMIT 自身失败时事务可能已结束，ROLLBACK 会再抛错并掩盖原始异常。
      try {
        await connection.rollback();
      } catch {
        // 保留原始错误：回滚失败说明连接已不可用，原始异常更有诊断价值。
      }
      throw error;
    } finally {
      connection.release();
    }
  }
}

export function createMysqlDatabase(pool: MysqlPool, options: { translateSqliteDialect?: boolean } = {}): MysqlDatabase {
  return new MysqlAsyncDatabase(pool, options);
}
