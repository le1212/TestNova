import type { Migration } from './types.js';

/**
 * 原型端兜底回填：原型名匹配不到端、但该原型独占的文档已经人工标端时，继承文档端。
 *
 * 典型场景：项目端名是「运营管理端」，原型名是「XX-后台商家系统」，名称匹配天然失败；
 * 但用户在需求列表里已经把这份文档标成「运营管理端」。此时原型仍显示未标端，
 * 后续从该原型生成草稿会被入口守卫拦住。本迁移只处理「独占一个原型且端唯一」的文档，
 * 混装文档与人工已设原型端一律不动。
 */
export const prototypeEndpointDocBackfill: Migration = {
  version: 97,
  name: 'prototype-endpoint-doc-backfill',
  up(db) {
    db.exec(`
      UPDATE prototypes
      SET endpoint_id = (
        SELECT MIN(r.endpoint_id)
        FROM requirements r
        WHERE r.endpoint_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM requirement_board_links l WHERE l.requirement_id = r.id AND l.prototype_id = prototypes.id)
          AND (SELECT COUNT(DISTINCT l2.prototype_id) FROM requirement_board_links l2 WHERE l2.requirement_id = r.id) = 1
      )
      WHERE endpoint_id IS NULL
        AND (
          SELECT COUNT(DISTINCT r.endpoint_id)
          FROM requirements r
          WHERE r.endpoint_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM requirement_board_links l WHERE l.requirement_id = r.id AND l.prototype_id = prototypes.id)
            AND (SELECT COUNT(DISTINCT l2.prototype_id) FROM requirement_board_links l2 WHERE l2.requirement_id = r.id) = 1
        ) = 1
    `);
  },
};
