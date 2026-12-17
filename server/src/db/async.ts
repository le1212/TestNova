/**
 * 跨驱动异步数据访问层（MySQL 迁移阶段 1）。
 *
 * 现状：better-sqlite3 是同步驱动，业务代码到处 `db.prepare(...).get()`；
 * 目标：调用方只认 `await adb.get()/all()/run()/tx()`，切到 mysql2 时业务代码不再改。
 *
 * 事务隔离（本层最关键的约束）：SQLite 是单连接驱动，查询异步化后事务回调里的 await
 * 会让出事件循环。若其他请求的查询照常执行，它们会混进同一个事务（读到未提交数据，
 * 甚至被回滚一起带走）。因此用 AsyncLocalStorage 标记事务上下文：
 *   - 事务内的查询直接复用连接（已持有串行权）；
 *   - 事务外的查询排队等待当前事务提交/回滚。
 *
 * 占位符统一 `?`：SQLite 与 mysql2 都支持，迁移方言时只需改语法差异，不改调用签名。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type Database from 'better-sqlite3';

export type SqlParam = string | number | bigint | boolean | null | Buffer | Uint8Array;

export interface RunResult {
  changes: number;
  /** SQLite 自增 id；MySQL 驱动只在 INSERT 后有值，其余语义为 0。 */
  lastInsertRowid: number;
}

export interface AsyncQueryable {
  get<T>(sql: string, params?: readonly SqlParam[]): Promise<T | undefined>;
  all<T>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
  run(sql: string, params?: readonly SqlParam[]): Promise<RunResult>;
  /**
   * 过渡期逃生舱（仅 SQLite 适配层提供）：供尚未异步化的同步辅助函数（rbac 权限判定、
   * 旧服务的 prepare 调用）在迁移过程中复用同一连接与事务。
   *
   * 约束：MySQL 适配层不实现该成员；阶段 1 结束时必须不存在任何 `.raw` 调用方
   * （`grep -rn "\.raw" server/src` 应为空），否则切换驱动时会直接报错。
   */
  readonly raw?: Database.Database;
}

export interface AsyncDatabase extends AsyncQueryable {
  tx<T>(fn: (tx: AsyncQueryable) => Promise<T>): Promise<T>;
}

/**
 * 底层 SQLite 连接的最小结构：既能接 better-sqlite3 实例，也能接 migrationUtils 的窄类型
 * （MCP / capability 上下文的注入连接）。只依赖 prepare/exec 两个能力。
 */
export interface SqliteConnection {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
  exec(sql: string): void;
}

class SqliteAsyncDatabase implements AsyncDatabase {
  private readonly inTransaction = new AsyncLocalStorage<true>();
  /** 串行队列：同一时刻只有一个事务或事务外查询在执行。 */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly dbHandle: SqliteConnection) {}

  /** 过渡期逃生舱：暴露底层连接给尚未迁移的同步辅助函数。 */
  get raw(): Database.Database {
    // 过渡舱：调用方已按 better-sqlite3 语义使用（相位 1 结束后清零）
    return this.dbHandle as unknown as Database.Database;
  }

  private async exclusive<T>(fn: () => T | Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private schedule<T>(fn: () => T): Promise<T> {
    // 事务内已持有连接与串行权，直接执行；事务外必须排队，避免插进别人的事务。
    if (this.inTransaction.getStore()) return Promise.resolve().then(fn);
    return this.exclusive(fn);
  }

  get<T>(sql: string, params: readonly SqlParam[] = []): Promise<T | undefined> {
    return this.schedule(() => this.dbHandle.prepare(sql).get(...params) as T | undefined);
  }

  all<T>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
    return this.schedule(() => this.dbHandle.prepare(sql).all(...params) as T[]);
  }

  run(sql: string, params: readonly SqlParam[] = []): Promise<RunResult> {
    return this.schedule(() => {
      const result = this.dbHandle.prepare(sql).run(...params) as { changes?: number | bigint; lastInsertRowid?: number | bigint };
      return {
        changes: Number(result.changes),
        lastInsertRowid: Number(result.lastInsertRowid || 0),
      };
    });
  }

  async tx<T>(fn: (tx: AsyncQueryable) => Promise<T>): Promise<T> {
    if (this.inTransaction.getStore()) {
      throw new Error('不支持嵌套事务：请在同一个 tx 回调里完成全部写操作');
    }
    return this.exclusive(async () => {
      this.dbHandle.exec('BEGIN IMMEDIATE');
      try {
        const result = await this.inTransaction.run(true, () => fn(this));
        this.dbHandle.exec('COMMIT');
        return result;
      } catch (error) {
        // COMMIT 自身失败时事务可能已不存在，ROLLBACK 会再抛错并掩盖原始异常。
        try {
          this.dbHandle.exec('ROLLBACK');
        } catch {
          // 保留原始错误：回滚失败说明连接/事务状态已不可用，原始错误更有诊断价值。
        }
        throw error;
      }
    });
  }
}

export function createAsyncDatabase(raw: SqliteConnection): AsyncDatabase {
  return new SqliteAsyncDatabase(raw);
}

/**
 * 同步驱动 → AsyncQueryable 的过渡适配器：用于「连接由外部注入、尚未迁移」的调用路径
 * （典型：MCP 上下文注入的 database）。它不参与 asyncDb 的事务串行队列，因此只能用于
 * **不开启事务**的路径；阶段 1 结束后应随调用方一并移除。
 */
export function wrapSyncDatabase(database: {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
  exec?(sql: string): unknown;
}): AsyncDatabase {
  const adapter: AsyncDatabase = {
    get: async <T,>(sql: string, params: readonly SqlParam[] = []) => database.prepare(sql).get(...params) as T | undefined,
    all: async <T,>(sql: string, params: readonly SqlParam[] = []) => database.prepare(sql).all(...params) as T[],
    run: async (sql: string, params: readonly SqlParam[] = []) => {
      const result = database.prepare(sql).run(...params) as { changes?: number | bigint; lastInsertRowid?: number | bigint };
      return { changes: Number(result.changes || 0), lastInsertRowid: Number(result.lastInsertRowid || 0) };
    },
    tx: async <T,>(fn: (tx: AsyncQueryable) => Promise<T>): Promise<T> => {
      if (!database.exec) throw new Error('注入的数据库连接不支持事务：缺少 exec()');
      database.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(adapter);
        database.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          database.exec('ROLLBACK');
        } catch {
          // 保留原始异常；回滚失败说明连接已不可用。
        }
        throw error;
      }
    },
    raw: database as unknown as Database.Database,
  };
  return adapter;
}
