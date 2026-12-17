import type { Migration } from './types.js';
import { derivePointsFromProtoRaw, PROTO_DOC_DESCRIPTION } from '../../services/requirements/protoPoints.js';
import { matchEndpointInText, type EndpointRef } from '../../services/requirementPointMatch.js';

/**
 * 原型草稿文档存量自愈：批次四上线初期，confirm 落库只写了原文与章节↔画板绑定，
 * 没有按章节生成需求点，导致这类文档覆盖统计恒 0、无法提取测试点（半条链路）。
 * 按描述标记精确识别「原型草稿落库 + 零需求点 + 有原文」的文档，按 `## 章节标题`
 * 确定性回填需求点（与 confirm 同一推导实现，口径一致）。
 * 边界如实声明：追加过章节但已有需求点的文档（无法与人工内容区分）不在回填范围。
 */
export const prototypeDocPointsBackfill: Migration = {
  version: 81,
  name: 'prototype-doc-points-backfill',
  up(db) {
    const docs = db
      .prepare(
        `SELECT r.id, r.project_id, r.raw_content FROM requirements r
         WHERE r.description = ? AND r.raw_content IS NOT NULL AND r.raw_content != ''
           AND NOT EXISTS (SELECT 1 FROM requirement_points p WHERE p.requirement_id = r.id)`
      )
      .all(PROTO_DOC_DESCRIPTION) as Array<{ id: number; project_id: number; raw_content: string }>;
    if (!docs.length) return;
    const insertPoint = db.prepare(
      `INSERT INTO requirement_points (requirement_id, title, description, priority, status, sort) VALUES (?, ?, ?, 'P2', 'open', ?)`
    );
    const insertPointWithEndpoint = db.prepare(
      `INSERT INTO requirement_points (requirement_id, title, description, priority, endpoint_id, status, sort) VALUES (?, ?, ?, 'P2', ?, 'open', ?)`
    );
    const endpointStmt = db.prepare(`SELECT id, name FROM project_endpoints WHERE project_id = ? ORDER BY sort, id`);
    const prototypeNameStmt = db.prepare(
      `SELECT DISTINCT prot.name FROM requirement_board_links l
       JOIN prototypes prot ON prot.id = l.prototype_id WHERE l.requirement_id = ?`
    );
    for (const doc of docs) {
      const points = derivePointsFromProtoRaw(doc.raw_content);
      if (!points.length) continue;
      // 端归属与 confirm 同口径：从文档绑定的原型名受控匹配
      const prototypeNames = (prototypeNameStmt.all(doc.id) as Array<{ name: string }>).map((row) => row.name);
      const endpoints = endpointStmt.all(doc.project_id) as EndpointRef[];
      const matched = matchEndpointInText(prototypeNames.join(' '), endpoints);
      const endpointId = matched ? matched.id : null;
      const tx = db.transaction(() => {
        points.forEach((point, index) => {
          const base = [doc.id, point.title, point.description] as const;
          if (endpointId !== null) insertPointWithEndpoint.run(...base, endpointId, index + 1);
          else insertPoint.run(...base, index + 1);
        });
      });
      tx();
    }
  },
};
