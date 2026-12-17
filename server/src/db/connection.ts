import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createAsyncDatabase, type AsyncDatabase } from './async.js';
import { resolveDatabaseTarget } from './driver.js';
import { createMysqlDatabase, openMysqlPool } from './mysql.js';

/**
 * 数据目录：默认跟随进程工作目录；TCM_DATA_DIR 显式指定时重定向。
 * 用途：多实例部署共用一份代码、集成测试把数据库隔离到一次性临时目录
 * （测试进程在加载任何 src 模块前设置该变量，全局 db 单例即指向隔离库）。
 */
const dataRoot = process.env.TCM_DATA_DIR && process.env.TCM_DATA_DIR.trim()
  ? resolve(process.env.TCM_DATA_DIR.trim())
  : join(process.cwd(), 'data');
export const DATA_DIR = dataRoot;
export const ATTACH_DIR = join(DATA_DIR, 'attachments');
/** AI 对话图片与执行证据附件生命周期不同（随会话删除），单独目录便于清理与统计。 */
export const AI_ATTACH_DIR = join(DATA_DIR, 'ai-attachments');
export const EXPORT_DIR = join(DATA_DIR, 'exports');
export const BACKUP_DIR = join(DATA_DIR, 'backups');
export const WORKSPACE_DIR = join(DATA_DIR, 'workspace');
/** Agent 超长工具结果的落盘目录，模型凭句柄按需回读（toolResultStore）。 */
export const AI_TOOL_RESULT_DIR = join(DATA_DIR, 'ai-tool-results');
/** 原型包与画板切图的落盘目录（XDpacks 包原样保留，供画板图与后续内嵌查看使用）。 */
export const PROTOTYPE_DIR = join(DATA_DIR, 'prototypes');

for (const directory of [DATA_DIR, ATTACH_DIR, AI_ATTACH_DIR, EXPORT_DIR, BACKUP_DIR, WORKSPACE_DIR, AI_TOOL_RESULT_DIR, PROTOTYPE_DIR]) {
  mkdirSync(directory, { recursive: true });
}

const target = resolveDatabaseTarget();
export const DATABASE_DRIVER = target.driver;

/** MySQL 驱动下不存在同步连接：任何遗留的同步访问都必须显式失败，而不是静默改库。 */
function unsupportedSyncDatabase(): Database.Database {
  const fail = (): never => {
    throw new Error('MySQL 驱动下禁止同步数据库访问：请改用 asyncDb（阶段 1 已清零 .raw，仍有同步 db 调用点需迁移）');
  };
  return new Proxy({} as Database.Database, { get: fail });
}

let sqliteHandle: Database.Database | null = null;
let asyncDatabase: AsyncDatabase;
if (target.driver === 'mysql') {
  asyncDatabase = createMysqlDatabase(openMysqlPool(target.mysqlUrl!));
} else {
  const handle = new Database(join(DATA_DIR, 'tcm.db'));
  handle.pragma('journal_mode = WAL');
  handle.pragma('foreign_keys = ON');
  // ---- 性能调优（682MB 量级生产库；默认值对大库严重偏小）----
  // 并发写等待 60s 而非立刻抛 SQLITE_BUSY（WAL 下写互斥，批量写/备份与正常请求并发时必需）
  handle.pragma('busy_timeout = 60000');
  // 页缓存 64MB（负值 = KiB；默认 2MB 意味着热数据基本不驻留内存，每个子查询都可能触发磁盘读）
  handle.pragma('cache_size = -65536');
  // 256MB 内存映射：大表热点页直接走 mmap，减少 read syscall
  handle.pragma('mmap_size = 268435456');
  // WAL 模式下的安全档位：断电最多丢最后一次事务，不会损坏库（默认 FULL 每次提交都 fsync）
  handle.pragma('synchronous = NORMAL');
  // 临时表/排序走内存：GROUP BY 聚合与 ORDER BY 不再落临时盘文件
  handle.pragma('temp_store = MEMORY');
  sqliteHandle = handle;
  asyncDatabase = createAsyncDatabase(handle);
}

/** 同步句柄：SQLite 驱动可用；MySQL 驱动为失败代理（用于暴露未迁移的同步调用）。 */
export const db = (sqliteHandle ?? unsupportedSyncDatabase()) as Database.Database;

/**
 * 异步数据访问层的唯一实例（迁移阶段 1）。
 * 必须只在这里创建：每个实例持有自己的事务串行队列，重复创建会让调用方各自排队，
 * 事务隔离形同虚设。db/index.ts 只做 re-export，不得再次 createAsyncDatabase。
 */
export const asyncDb: AsyncDatabase = asyncDatabase;
