import type { Migration } from './types.js';
import { ensureColumns, ensureIndex } from '../migrationUtils.js';
import { matchEndpointInText, type EndpointRef } from '../../services/requirementPointMatch.js';

/**
 * 原型显式端绑定 + 存量安全回填。
 *
 * 背景（严重缺陷根因）：原型只靠「名称包含端名」推导归属，后台原型名「XX-后台商家系统」
 * 与端名「运营管理端」对不上时，由它生成的文档/需求点全部没有端；后续 AI 生成用例只能
 * 从项目端清单里猜，管理端需求被写成小程序操作。端归属必须是原型上的显式事实，不能靠猜。
 *
 * 回填口径（只做无歧义的部分，宁缺勿错）：
 * 1. 原型端：按原型名与项目端名做一次受控匹配（小程序 → 小程序端）；匹配不到保持 NULL，
 *    由人工在原型库确认——人工确认后由 API 把归属传播到单原型文档与需求点。
 * 2. 文档端：仅当文档只绑定了一个原型、且该原型已有端时，写入文档端；混装文档绝不推断。
 * 3. 需求点端：仅当文档满足上面的单原型条件且已标端时，补齐 NULL 的点；已有值不覆盖。
 */
export const prototypeEndpointBinding: Migration = {
  version: 96,
  name: 'prototype-endpoint-binding',
  up(db) {
    ensureColumns(db, 'prototypes', [{ name: 'endpoint_id', definition: 'INTEGER' }]);
    ensureIndex(db, `CREATE INDEX IF NOT EXISTS idx_prototypes_endpoint ON prototypes(endpoint_id)`);

    const projects = db.prepare(`SELECT id FROM projects`).all() as Array<{ id: number }>;
    for (const project of projects) {
      const endpoints = db
        .prepare(`SELECT id, name FROM project_endpoints WHERE project_id = ? ORDER BY sort, id`)
        .all(project.id) as EndpointRef[];
      if (!endpoints.length) continue;
      const prototypes = db
        .prepare(`SELECT id, name FROM prototypes WHERE project_id = ? AND endpoint_id IS NULL`)
        .all(project.id) as Array<{ id: number; name: string }>;
      for (const prototype of prototypes) {
        const matched = matchEndpointInText(prototype.name, endpoints);
        if (matched) db.prepare(`UPDATE prototypes SET endpoint_id = ? WHERE id = ?`).run(matched.id, prototype.id);
      }
    }

    // 单原型文档：绑定原型唯一且已标端 → 写入文档端（混装文档 DISTINCT 会 >1，天然跳过）
    db.exec(`
      UPDATE requirements
      SET endpoint_id = (
        SELECT MAX(p.endpoint_id)
        FROM requirement_board_links l JOIN prototypes p ON p.id = l.prototype_id
        WHERE l.requirement_id = requirements.id
      )
      WHERE endpoint_id IS NULL
        AND id IN (
          SELECT l.requirement_id
          FROM requirement_board_links l JOIN prototypes p ON p.id = l.prototype_id
          GROUP BY l.requirement_id
          HAVING COUNT(DISTINCT l.prototype_id) = 1 AND MAX(p.endpoint_id) IS NOT NULL
        )
    `);

    // 单原型文档的需求点：只补 NULL，已有端不覆盖
    db.exec(`
      UPDATE requirement_points
      SET endpoint_id = (SELECT r.endpoint_id FROM requirements r WHERE r.id = requirement_points.requirement_id)
      WHERE endpoint_id IS NULL
        AND requirement_id IN (
          SELECT r.id
          FROM requirements r
          JOIN requirement_board_links l ON l.requirement_id = r.id
          JOIN prototypes p ON p.id = l.prototype_id
          WHERE r.endpoint_id IS NOT NULL
          GROUP BY r.id
          HAVING COUNT(DISTINCT l.prototype_id) = 1
        )
    `);
  },
};
