import type { Migration } from './types.js';
import { ensureColumns, ensureIndex } from '../migrationUtils.js';

/**
 * 自动化场景定时执行（对标 MeterSphere 测试计划定时任务）：
 * - 新表 automation_schedules：一个任务 = 一组场景 + 环境 + 节奏（daily/weekly/monthly/cron）。
 *   next_run_at 用 epoch ms 持久化（沿用 autoSync/opsHealthScan 的节拍持久化范式），进程重启不丢拍。
 * - automation_scenario_runs 补 schedule_id 列：定时触发本质是批量执行，trigger_type 沿用 'batch'
 *   （扩展 CHECK 需整表重建；runs 是 run_items/attempts 的父表，迁移事务内 foreign_keys=ON 无法安全重建，
 *   见 092 的教训），运行来源由 schedule_id IS NOT NULL 标记，前端据此显示「定时」标签。
 */
export const automationSchedules: Migration = {
  version: 129,
  name: 'automation-schedules',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS automation_schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        scenario_ids TEXT NOT NULL DEFAULT '[]',
        environment_name TEXT NOT NULL DEFAULT '',
        continue_on_failure INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('daily','weekly','monthly','cron')),
        schedule_config TEXT NOT NULL DEFAULT '{}',
        next_run_at INTEGER,
        last_run_at TEXT,
        last_run_id INTEGER,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(project_id, name)
      );
    `);
    ensureIndex(db, 'CREATE INDEX IF NOT EXISTS idx_automation_schedules_due ON automation_schedules(enabled, next_run_at)');
    ensureColumns(db, 'automation_scenario_runs', [
      { name: 'schedule_id', definition: 'INTEGER REFERENCES automation_schedules(id) ON DELETE SET NULL' },
    ]);
  },
};
