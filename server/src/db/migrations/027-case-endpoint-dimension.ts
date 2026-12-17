import type { Migration } from './types.js';

type EndpointRow = { id: number; endpoint_key: string; name: string; sort: number };

/** 端 key 与模块顶层名称的别名映射，用于把存量用例从模块树推导适用端。 */
const ENDPOINT_MODULE_ALIASES: Record<string, string[]> = {
  store_web: ['门店 Web 端', '门店端', '门店'],
  user_app: ['用户端', '客户端'],
  employee_app: ['员工端'],
  ops_admin: ['运营管理端', '管理端', '后台'],
};

/** 重建 round_case_execution：增加 endpoint 维度，唯一约束改为 (round, case, COALESCE(endpoint,0))。 */
function rebuildRoundCaseExecution(db: Parameters<Migration['up']>[0]): void {
  db.exec(`
    CREATE TABLE round_case_execution_endpoint_dimension (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      endpoint_id INTEGER REFERENCES project_endpoints(id) ON DELETE CASCADE,
      result TEXT NOT NULL DEFAULT 'unexecuted',
      source TEXT NOT NULL DEFAULT 'manual',
      executor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actual_result TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      defect_id INTEGER REFERENCES defects(id) ON DELETE SET NULL,
      latest_record_id INTEGER REFERENCES exec_records(id) ON DELETE SET NULL,
      version_no INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    INSERT INTO round_case_execution_endpoint_dimension
      (id, round_id, case_id, endpoint_id, result, source, executor_user_id, actual_result, reason, defect_id, latest_record_id, version_no, updated_at)
    SELECT id, round_id, case_id, NULL, result, source, executor_user_id, actual_result, reason, defect_id, latest_record_id, version_no, updated_at
      FROM round_case_execution;
    DROP TABLE round_case_execution;
    ALTER TABLE round_case_execution_endpoint_dimension RENAME TO round_case_execution;
    CREATE UNIQUE INDEX idx_round_case_execution_instance
      ON round_case_execution(round_id, case_id, COALESCE(endpoint_id, 0));
    CREATE INDEX idx_round_case_execution_round ON round_case_execution(round_id);
  `);
}

export const caseEndpointDimension: Migration = {
  version: 27,
  name: 'case-endpoint-dimension',
  up(db) {
    // 1) 设计层：用例 ↔ 端 多对多
    db.exec(`
      CREATE TABLE IF NOT EXISTS case_endpoints (
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        endpoint_id INTEGER NOT NULL REFERENCES project_endpoints(id) ON DELETE CASCADE,
        PRIMARY KEY (case_id, endpoint_id)
      );
      CREATE INDEX IF NOT EXISTS idx_case_endpoints_endpoint ON case_endpoints(endpoint_id);
    `);

    // 2) 执行层：执行记录/执行事件补端维度，轮次补测试范围
    db.exec(`
      ALTER TABLE exec_records ADD COLUMN endpoint_id INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_records_endpoint ON exec_records(endpoint_id);
      ALTER TABLE rounds ADD COLUMN scope_endpoints TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE execution_events ADD COLUMN endpoint_id INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL;
    `);

    // 3) 轮内执行状态表重建为按端实例
    rebuildRoundCaseExecution(db);

    // 4) 存量推导：按模块树顶层名称把用例归到对应端；顶层为公共能力/无法识别的保持不分端
    const projects = db.prepare(`SELECT id FROM projects`).all() as Array<{ id: number }>;
    const insertPair = db.prepare(`INSERT OR IGNORE INTO case_endpoints (case_id, endpoint_id) VALUES (?, ?)`);
    for (const { id: projectId } of projects) {
      const endpoints = db.prepare(`SELECT id, endpoint_key FROM project_endpoints WHERE project_id = ?`).all(projectId) as Array<{ id: number; endpoint_key: string }>;
      const endpointIdByKey = new Map(endpoints.map((e) => [e.endpoint_key, e.id]));
      const topLevel = db.prepare(
        `SELECT m.id, m.name FROM modules m WHERE m.project_id = ? AND m.parent_id IS NULL`
      ).all(projectId) as Array<{ id: number; name: string }>;
      const endpointIdByTopModule = new Map<number, number | null>();
      for (const mod of topLevel) {
        let matched: number | null = null;
        for (const [key, aliases] of Object.entries(ENDPOINT_MODULE_ALIASES)) {
          const endpointId = endpointIdByKey.get(key);
          if (endpointId && aliases.includes(mod.name)) { matched = endpointId; break; }
        }
        endpointIdByTopModule.set(mod.id, matched);
      }
      const resolveTop = (moduleId: number | null): number | null => {
        let cursor = moduleId;
        for (let depth = 0; cursor && depth < 8; depth += 1) {
          if (endpointIdByTopModule.has(cursor)) return endpointIdByTopModule.get(cursor) ?? null;
          const row = db.prepare(`SELECT parent_id FROM modules WHERE id = ?`).get(cursor) as { parent_id: number | null } | undefined;
          cursor = row?.parent_id ?? null;
        }
        return null;
      };
      const cases = db.prepare(`SELECT id, module_id FROM cases WHERE project_id = ? AND deleted_at IS NULL`).all(projectId) as Array<{ id: number; module_id: number | null }>;
      for (const c of cases) {
        const endpointId = resolveTop(c.module_id);
        if (endpointId) insertPair.run(c.id, endpointId);
      }
    }

    // 5) 存量执行记录：按用例适用端回填端维度（历史轮内状态行不分端，保持 NULL）
    db.exec(`
      INSERT OR IGNORE INTO case_endpoints (case_id, endpoint_id)
      SELECT DISTINCT er.case_id, ce.endpoint_id
        FROM exec_records er
        JOIN case_endpoints ce ON ce.case_id = er.case_id;
    `);
  },
};
