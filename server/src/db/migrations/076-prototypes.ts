import type { Migration } from './types.js';

/**
 * 原型图管理：设计标注包（XDpacks）/ 散图 / 在线链接 / 设计源文件归档统一入库，
 * 画板（artboard）结构化后可与需求文档章节绑定，并为 AI 多模态测试点生成预留图片资产。
 *
 * - prototypes 是「素材实体」：一个 XDpacks 包、一批散图或一条在线链接各占一行；
 *   文件落盘 data/prototypes/<storage_path>/，随 data/ 整体忽略不入库。
 * - prototype_boards 是画板：XDpacks 的 artboard 或散图的单张图片，image_path 相对 storage_path。
 * - requirement_board_links 是「需求章节 ↔ 画板」绑定：section_id（s-N）与 section_title 在绑定时快照，
 *   原文变更导致章节漂移时可凭快照检测并修复；board_name 快照用于版本更替后画板被删时的展示与按名迁移。
 *   prototype_id 冗余落列：版本更替删除旧画板后 board_id 被 FK 置空，仍需按原型圈定绑定做按名迁移；
 *   board_id 允许为空（ON DELETE SET NULL）：未迁移成功的绑定不能静默消失，由 drifted 标记兜底。
 */
export const prototypes: Migration = {
  version: 76,
  name: 'prototypes',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS prototypes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        source_type TEXT NOT NULL DEFAULT 'xdpacks' CHECK (source_type IN ('xdpacks','images','link','source')),
        link_url TEXT NOT NULL DEFAULT '',
        storage_path TEXT NOT NULL DEFAULT '',
        version_label TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_prototypes_project ON prototypes(project_id);

      CREATE TABLE IF NOT EXISTS prototype_boards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        prototype_id INTEGER NOT NULL REFERENCES prototypes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        external_guid TEXT NOT NULL DEFAULT '',
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        image_path TEXT NOT NULL DEFAULT '',
        thumb_path TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_prototype_boards_prototype ON prototype_boards(prototype_id);

      CREATE TABLE IF NOT EXISTS requirement_board_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        prototype_id INTEGER NOT NULL REFERENCES prototypes(id) ON DELETE CASCADE,
        board_id INTEGER REFERENCES prototype_boards(id) ON DELETE SET NULL,
        board_name TEXT NOT NULL DEFAULT '',
        section_id TEXT NOT NULL DEFAULT '',
        section_title TEXT NOT NULL DEFAULT '',
        drifted INTEGER NOT NULL DEFAULT 0,
        bound_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(requirement_id, board_id, section_id)
      );
      CREATE INDEX IF NOT EXISTS idx_requirement_board_links_requirement ON requirement_board_links(requirement_id);
      CREATE INDEX IF NOT EXISTS idx_requirement_board_links_board ON requirement_board_links(board_id);
    `);
  },
};
