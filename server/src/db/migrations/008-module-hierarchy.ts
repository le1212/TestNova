import type { Migration } from './types.js';

function findOrCreateModule(db: Parameters<Migration['up']>[0], projectId: number, name: string, parentId: number | null): number {
  const existing = db
    .prepare(`SELECT id FROM modules WHERE project_id = ? AND name = ? AND parent_id IS ?`)
    .get(projectId, name, parentId) as { id: number } | undefined;
  if (existing) return existing.id;
  const max = db
    .prepare(`SELECT COALESCE(MAX(sort), 0) AS s FROM modules WHERE project_id = ? AND parent_id IS ?`)
    .get(projectId, parentId) as { s: number };
  const result = db
    .prepare(`INSERT INTO modules (project_id, name, sort, parent_id) VALUES (?, ?, ?, ?)`)
    .run(projectId, name, max.s + 1, parentId) as { lastInsertRowid: number | bigint };
  return Number(result.lastInsertRowid);
}

export const moduleHierarchy: Migration = {
  version: 8,
  name: 'normalize-module-hierarchy',
  up(db) {
    const rows = db.prepare(`SELECT * FROM modules WHERE instr(name, '/') > 0`).all() as any[];
    if (!rows.length) return;
    for (const row of rows) {
      const levels = String(row.name).split('/').map((value) => value.trim()).filter(Boolean);
      if (levels.length < 2) continue;
      let parentId: number | null = null;
      for (let index = 0; index < levels.length - 1; index++) {
        parentId = findOrCreateModule(db, row.project_id, levels[index], parentId);
      }
      db.prepare(`UPDATE modules SET name = ?, parent_id = ? WHERE id = ?`).run(
        levels[levels.length - 1],
        parentId,
        row.id,
      );
    }
  },
};
