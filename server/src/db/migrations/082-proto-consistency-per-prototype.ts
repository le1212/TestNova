import type { Migration } from './types.js';
import { ensureColumns, ensureIndex } from '../migrationUtils.js';

/**
 * 走查结果按原型收口（缺陷修复）：一致性走查的计算范围是「当前查看的原型」，
 * 缓存却按需求文档存取（每需求取最新一行），导致未绑定原型的面板显示其他原型
 * 的走查结果、多原型结果互相覆盖、「已过期」标记失效。
 * - prototype_id：走查行归属的原型，可空（存量行归属无法唯一判定时为 NULL）；
 *   GET 按需求 + 原型取最新行，NULL 行不匹配任何原型，永不展示错误归属。
 * - walk_snapshot：客户端发起走查时的绑定快照（面板与服务端同一 JSON 形状），
 *   恢复展示时如实比对当前绑定，差异即标「已过期」，不再把基准对齐成当前状态。
 * 存量回填：走查行没有记录当时画板，但面板只能按单一原型发起走查，因此绑定关系
 * 恰好全部指向同一原型的文档可唯一回填；跨原型/零绑定文档无法事后判定归属，置 NULL。
 */
export const protoConsistencyPerPrototype: Migration = {
  version: 82,
  name: 'proto-consistency-per-prototype',
  up(db) {
    ensureColumns(db, 'proto_consistency_runs', [
      { name: 'prototype_id', definition: 'INTEGER REFERENCES prototypes(id) ON DELETE CASCADE' },
      { name: 'walk_snapshot', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
    // 列已加、回填前存量行的 prototype_id 为 NULL（ALTER 默认）；只补 NULL 行，
    // 重跑时绑定关系若已变化不改写既有回填结论
    db.exec(`
      UPDATE proto_consistency_runs
      SET prototype_id = (
        SELECT MIN(l.prototype_id)
        FROM requirement_board_links l
        WHERE l.requirement_id = proto_consistency_runs.requirement_id
          AND (
            SELECT COUNT(DISTINCT li.prototype_id)
            FROM requirement_board_links li
            WHERE li.requirement_id = proto_consistency_runs.requirement_id
          ) = 1
      )
      WHERE prototype_id IS NULL
    `);
    ensureIndex(db, `CREATE INDEX IF NOT EXISTS idx_proto_consistency_proto ON proto_consistency_runs(requirement_id, prototype_id, id DESC)`);
  },
};
