/**
 * JSON 备份的序列化与反序列化。
 *
 * 原实现把整库读成对象图再 JSON.stringify 成单个字符串：131 MB 的库仅 ai_chunks 一张表就有
 * 444 MB JSON，既超过 V8 的单字符串上限（约 5.36 亿字符）必然抛 RangeError，也在序列化的
 * 数秒内阻塞整个事件循环。这里改为逐行流式写出，内存只驻留单行。
 *
 * 向量列（ai_chunks.embedding / embedding_vec）是可由正文重建的派生数据，导出让备份体积膨胀
 * 约 4 倍且必然撑爆字符串上限，因此不导出；导出的 ai_chunks 行统一记为待重建，避免恢复出
 * 「状态 ready 但没有向量」的静默降级数据。触发器维护的派生队列表同理见 DERIVED_QUEUE_TABLES。
 */
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';
import { db } from '../../../db.js';
import * as backupRepo from '../../../db/sqlite/backupJson.js';

/** 派生列不导出：可由重建索引恢复。新增「体积大且可重建」的列时在此登记。 */
const DERIVED_COLUMNS: Record<string, readonly string[]> = {
  ai_chunks: ['embedding', 'embedding_vec'],
};

/** 派生列被剔除后需要改写的状态列。 */
const DERIVED_OVERRIDES: Record<string, Record<string, unknown>> = {
  ai_chunks: { embedding_status: 'pending', embedding_error: null },
};

/**
 * 由触发器维护的派生队列表：内容在业务表写入时由触发器自动生成（RAG 重索引队列、机器人通知派发队列）。
 * 它们既不该出现在备份里（恢复业务数据时触发器会重建），也不能整表回写——恢复过程插入业务行会先触发
 * 触发器写入这些表，再回写备份里的同名行就会撞唯一约束（实测直接让恢复失败）。
 * 恢复时清空它们，交由触发器按恢复后的业务数据重新生成。
 */
export const DERIVED_QUEUE_TABLES: readonly string[] = ['ai_chunk_dirty', 'wechat_events', 'feishu_events', 'wecom_events'];

type BackupRow = Record<string, unknown>;

/** 备份覆盖的表：在全部业务表基础上排除触发器维护的派生队列表。 */
export function backupTableNames(database: BetterSqliteDatabase = db): string[] {
  return backupRepo.listBackupTableNamesSync(database).filter((name) => !DERIVED_QUEUE_TABLES.includes(name));
}

/** 清空派生队列表（恢复时调用）：内容由触发器按恢复后的业务数据重新生成。返回清空的表数。 */
export function clearDerivedQueueTables(database: BetterSqliteDatabase = db): number {
  const existing = new Set(backupRepo.listBackupTableNamesSync(database));
  let cleared = 0;
  for (const table of DERIVED_QUEUE_TABLES) {
    if (!existing.has(table)) continue;
    backupRepo.clearTableSync(table, database);
    cleared++;
  }
  return cleared;
}

/** 单行 → 可 JSON 化的对象：剔除派生列并改写派生状态。 */
export function encodeBackupRow(table: string, row: BackupRow): BackupRow {
  const dropped = DERIVED_COLUMNS[table];
  const encoded: BackupRow = {};
  for (const [column, value] of Object.entries(row)) {
    if (dropped?.includes(column)) continue;
    encoded[column] = value;
  }
  const overrides = DERIVED_OVERRIDES[table];
  if (overrides) for (const [column, value] of Object.entries(overrides)) encoded[column] = value;
  return encoded;
}

/**
 * 恢复时把导出值还原成可入库的值。
 * BLOB 列在 JSON 里是 `{ type: 'Buffer', data: [...] }`，直接入库会被 better-sqlite3 判为非法值
 * （含向量的历史备份因此必然恢复失败），这里还原成 Buffer；其余值原样返回。
 */
export function decodeBackupValue(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record.type === 'Buffer' && Array.isArray(record.data)) return Buffer.from(record.data as number[]);
  return value;
}

/** 恢复整行：逐列解码，列名在写库前另做白名单校验。 */
export function decodeBackupRow(row: BackupRow): BackupRow {
  const decoded: BackupRow = {};
  for (const [column, value] of Object.entries(row)) decoded[column] = decodeBackupValue(value);
  return decoded;
}

/**
 * 按 `{ 表名: [行...] }` 形状流式写出整库备份：每行只驻留一份，写入方负责背压与中断。
 * 形状与既有恢复接口一致，已发布的备份文件与恢复调用方都不受影响。
 */
export async function streamJsonBackup(write: (chunk: string) => Promise<void>, database: BetterSqliteDatabase = db): Promise<void> {
  await write('{\n');
  let firstTable = true;
  for (const table of backupTableNames(database)) {
    await write(`${firstTable ? '' : ',\n'}${JSON.stringify(table)}: [`);
    firstTable = false;
    let firstRow = true;
    const rows = backupRepo.iterateBackupRowsSync(table, database);
    for (const row of rows) {
      await write(`${firstRow ? '' : ','}\n${JSON.stringify(encodeBackupRow(table, row))}`);
      firstRow = false;
    }
    await write('\n]');
  }
  await write('\n}\n');
}
