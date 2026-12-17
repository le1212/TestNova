import type { Migration } from './types.js';

/** 需求资产接入 PRD 编码体系：requirements.code 存需求编号（REQ-xx），requirement_points.code 存测试点/需求点编号（TP-xxx）。 */
export const requirementCodes: Migration = {
  version: 53,
  name: 'requirement-codes',
  up(db) {
    const requirementCols = (db.prepare(`PRAGMA table_info(requirements)`).all() as Array<{ name: string }>).map((row) => row.name);
    if (!requirementCols.includes('code')) {
      db.exec(`ALTER TABLE requirements ADD COLUMN code TEXT`);
    }
    const pointCols = (db.prepare(`PRAGMA table_info(requirement_points)`).all() as Array<{ name: string }>).map((row) => row.name);
    if (!pointCols.includes('code')) {
      db.exec(`ALTER TABLE requirement_points ADD COLUMN code TEXT`);
    }
    // 编码在项目内唯一（空编码不限）；索引只放迁移里，避免存量库启动失败
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_requirements_code ON requirements(project_id, code) WHERE code IS NOT NULL`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_req_points_code ON requirement_points(requirement_id, code) WHERE code IS NOT NULL`);
  },
};
