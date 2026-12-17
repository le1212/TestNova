import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';
import { createHash } from 'node:crypto';

/**
 * 接口定义同步与 Mock 挂接（对标 MeterSphere「API 变更 → CASE 待同步 / Mock 期望挂 API」）：
 * - api_definitions.content_hash：定义契约（method/path/headers/body_type/body）指纹，
 *   保存时重算；存量行由本迁移统一回填，保证旧定义也能参与同步判定。
 * - api_cases.definition_hash：spawn-case / 同步时快照的定义指纹；与定义当前 hash
 *   不一致即「待同步」，NULL（存量无快照）不判待同步。
 * - mock_rules.definition_id：Mock 规则挂接口定义，可空（未挂接规则照常独立生效）。
 */
export const apiDefinitionSync: Migration = {
  version: 124,
  name: 'api-definition-sync',
  up(db) {
    ensureColumns(db, 'api_definitions', [
      { name: 'content_hash', definition: 'TEXT NOT NULL DEFAULT \'\'' },
    ]);
    ensureColumns(db, 'api_cases', [
      { name: 'definition_hash', definition: 'TEXT NOT NULL DEFAULT \'\'' },
    ]);
    ensureColumns(db, 'mock_rules', [
      { name: 'definition_id', definition: 'INTEGER REFERENCES api_definitions(id) ON DELETE SET NULL' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_mock_rules_definition ON mock_rules(definition_id);`);

    // 存量定义回填指纹：与运行时 computeDefinitionHash 同一口径，禁止另立算法。
    const rows = db.prepare(`SELECT id, method, path, headers, body_type, body FROM api_definitions`).all() as Array<{
      id: number; method: string; path: string; headers: string; body_type: string; body: string;
    }>;
    const update = db.prepare(`UPDATE api_definitions SET content_hash = ? WHERE id = ?`);
    for (const row of rows) {
      update.run(definitionContentHash(row), row.id);
    }
  },
};

/** 定义契约指纹：method + path + headers + body_type + body 归一后 SHA-256（与 routes/apitestDefinitions.ts 单一来源共用）。 */
export function definitionContentHash(input: {
  method: string; path: string; headers: string; body_type: string; body: string;
}): string {
  const normalized = {
    method: String(input.method || '').toUpperCase(),
    path: String(input.path || ''),
    headers: normalizeHeadersJson(input.headers),
    body_type: String(input.body_type || 'none'),
    body: String(input.body ?? ''),
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

/** headers JSON 键序无关归一：解析成功按数组逐项 [key,value,enabled] 重组（key 小写、空值剔除），失败按原文。 */
function normalizeHeadersJson(raw: string): unknown {
  let parsed: unknown;
  try { parsed = JSON.parse(String(raw || '[]')); } catch { return String(raw || ''); }
  if (!Array.isArray(parsed)) return String(raw || '');
  return parsed
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row))
    .map((row) => [
      String(row.key ?? '').trim().toLowerCase(),
      String(row.value ?? ''),
      row.enabled !== false,
    ])
    .filter((row) => Boolean(row[0]));
}
