type Database = {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
  exec(sql: string): void;
  transaction<T>(callback: () => T): () => T;
};

type ColumnDefinition = {
  name: string;
  definition: string;
};

function assertIdentifier(value: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`Invalid SQLite identifier: ${value}`);
  }
}

export function tableColumns(db: Database, table: string): Set<string> {
  assertIdentifier(table);
  const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

export function ensureColumns(db: Database, table: string, columns: ColumnDefinition[]): void {
  assertIdentifier(table);
  const existing = tableColumns(db, table);
  for (const { name, definition } of columns) {
    assertIdentifier(name);
    if (existing.has(name)) continue;
    db.exec(`ALTER TABLE "${table}" ADD COLUMN "${name}" ${definition}`);
    existing.add(name);
  }
}

export function ensureIndex(db: Database, sql: string): void {
  db.exec(sql);
}

export type { ColumnDefinition, Database };
