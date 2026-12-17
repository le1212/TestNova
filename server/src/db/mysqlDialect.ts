/**
 * SQLite → MySQL 运行时方言翻译（MySQL 迁移阶段 2）。
 *
 * 目标：业务 SQL 暂时保持 SQLite 写法，由 MySQL 适配层在发送前翻译，避免一次性
 * 改动分布在 routes/services/repositories 的数百处调用点。仅覆盖语义可安全对应的构造：
 *
 * - datetime('now'[,'localtime']) → NOW()；date('now'[,'localtime']) → CURDATE()
 * - ON CONFLICT(cols) DO UPDATE SET … → ON DUPLICATE KEY UPDATE …，excluded.col → VALUES(col)
 * - ON CONFLICT(cols) DO NOTHING → INSERT IGNORE（重复=0、插入=1，保持 SQLite changes 口径）
 * - INSERT OR IGNORE → INSERT IGNORE；INSERT OR REPLACE → REPLACE INTO
 * - COLLATE NOCASE → COLLATE utf8mb4_general_ci
 *
 * 另覆盖实际生产用法：julianday 差分（秒/天/小时）、date(X[, modifier])、
 * json_each 成员判断。不翻译：RETURNING（代码已改业务键回查）、GLOB、依赖 SQLite
 * `changes` 精确条数的多行 upsert。`||` 字符串拼接由连接池的 PIPES_AS_CONCAT 处理。
 */

export type SqliteStatementKind = 'plain' | 'upsert' | 'insert_ignore' | 'replace';

export interface TranslatedSqliteSql {
  sql: string;
  kind: SqliteStatementKind;
}

/** 从 openParenIndex 处的 '(' 找到匹配的 ')'；引号内容跳过。 */
function matchingParen(text: string, openParenIndex: number): number {
  let depth = 0;
  let quote = '';
  for (let i = openParenIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i += 1;
        else quote = '';
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** julianday/date 运算：按实际生产 SQL 的形态改写成 MySQL 等价表达式。 */
function rewriteJuliandayAndDate(sql: string): string {
  let out = sql;
  // CAST((julianday('now',…) - julianday(X)) AS INTEGER) → 相差天数
  out = out.replace(
    /CAST\s*\(\s*\(?\s*julianday\s*\(\s*'now'(?:\s*,\s*'localtime')?\s*\)\s*-\s*julianday\s*\(\s*([^()]+?)\s*\)\s*\)?\s*AS\s+INTEGER\s*\)/gi,
    (_match, column) => `FLOOR(TIMESTAMPDIFF(SECOND, ${column}, NOW()) / 86400)`,
  );
  // (julianday(A) - julianday(B) - COALESCE(C)/86400.0) * 86400 → 秒差 - 暂停秒数
  out = out.replace(
    /\(\s*julianday\s*\(\s*([^()]+?)\s*\)\s*-\s*julianday\s*\(\s*([^()]+?)\s*\)\s*-\s*COALESCE\s*\(([^()]*)\)\s*\/\s*86400\.0\s*\)\s*\*\s*86400/gi,
    (_match, a, b, c) => `(TIMESTAMPDIFF(SECOND, ${b}, ${a}) - COALESCE(${c}))`,
  );
  // (julianday(A) - julianday(B)) * N（86400=秒，24=小时）
  out = out.replace(
    /\(\s*julianday\s*\(\s*([^()]+?)\s*\)\s*-\s*julianday\s*\(\s*([^()]+?)\s*\)\s*\)\s*\*\s*(\d+(?:\.\d+)?)/gi,
    (_match, a, b, scale) => {
      const seconds = `TIMESTAMPDIFF(SECOND, ${b}, ${a})`;
      if (Number(scale) === 86400) return seconds;
      if (Number(scale) === 24) return `(${seconds} / 3600)`;
      return `(${seconds} * (${scale} / 86400))`;
    },
  );
  // julianday('now',…) - julianday(X) 与数字比较 → 秒差与 N 天比较
  out = out.replace(
    /julianday\s*\(\s*'now'(?:\s*,\s*'localtime')?\s*\)\s*-\s*julianday\s*\(\s*([^()]+?)\s*\)\s*([<>]=?|=)\s*(\d+(?:\.\d+)?)/gi,
    (_match, column, operator, days) => `TIMESTAMPDIFF(SECOND, ${column}, NOW()) ${operator} ${days} * 86400`,
  );
  // julianday('now',…) - julianday(X) 未参与比较时：转秒差
  out = out.replace(
    /julianday\s*\(\s*'now'(?:\s*,\s*'localtime')?\s*\)\s*-\s*julianday\s*\(\s*([^()]+?)\s*\)/gi,
    (_match, column) => `(TIMESTAMPDIFF(MICROSECOND, ${column}, NOW()) / 1000000.0)`,
  );
  // 残留的 julianday('now') → NOW()
  out = out.replace(/julianday\s*\(\s*'now'(?:\s*,\s*'localtime')?\s*\)/gi, 'NOW()');
  // 其余成对差分：按小数天保留（julianday 差值 × 86400 = 秒）
  out = out.replace(
    /julianday\s*\(\s*([^()]+?)\s*\)\s*-\s*julianday\s*\(\s*([^()]+?)\s*\)/gi,
    (_match, a, b) => `(TIMESTAMPDIFF(MICROSECOND, ${b}, ${a}) / 1000000.0)`,
  );
  // date/datetime('now'|X, '±N unit') → DATE_ADD(base, INTERVAL N UNIT)（含无 localtime 的写法）
  out = out.replace(
    /\b(datetime|date)\s*\(\s*([^,()]+?)\s*,\s*'([+-]?\d+)\s+(second|minute|hour|day|week|month|year)s?'\s*\)/gi,
    (_match, fn, value, amount, unit) => {
      const literal = String(value).trim().toLowerCase();
      const isNow = literal === 'now' || literal === "'now'";
      const base = isNow
        ? (fn.toLowerCase() === 'datetime' ? 'NOW()' : 'CURDATE()')
        : (fn.toLowerCase() === 'datetime' ? `TIMESTAMP(${value})` : `DATE(${value})`);
      return `DATE_ADD(${base}, INTERVAL ${amount} ${unit.toUpperCase()})`;
    },
  );
  // date('now'|X, 'start of month') → 当月 1 日
  out = out.replace(
    /\bdate\s*\(\s*([^,()]+?)\s*,\s*'start of month'\s*\)/gi,
    (_match, value) => {
      const literal = String(value).trim().toLowerCase();
      const base = literal === 'now' || literal === "'now'" ? 'CURDATE()' : `DATE(${value})`;
      return `DATE_SUB(${base}, INTERVAL DAYOFMONTH(${base}) - 1 DAY)`;
    },
  );
  // date('now','-N days','weekday 1') → 最近一个周一（SQLite weekday 向前找）
  out = out.replace(
    /\bdate\s*\(\s*'now'\s*,\s*'(-?\d+)\s+days?'\s*,\s*'weekday\s+(\d)'\s*\)/gi,
    (_match, days, weekday) => {
      const shifted = `DATE_SUB(CURDATE(), INTERVAL ${Math.abs(Number(days))} DAY)`;
      return `DATE_ADD(${shifted}, INTERVAL (7 - WEEKDAY(${shifted}) + ${weekday}) % 7 DAY)`;
    },
  );
  // date(X, '+' || EXPR || ' days') → DATE_ADD(DATE(X), INTERVAL (EXPR) DAY)
  out = out.replace(
    /date\s*\(\s*([^,()]+?)\s*,\s*'([+-])'\s*\|\|\s*(.+?)\s*\|\|\s*' days'\s*\)/gi,
    (_match, value, sign, expression) =>
      `${sign === '-' ? 'DATE_SUB' : 'DATE_ADD'}(DATE(${value}), INTERVAL (${expression}) DAY)`,
  );
  // 单参数 date(X) → DATE(X)（date('now') 已在上一步处理为 CURDATE()）
  out = out.replace(/\bdate\s*\(\s*([^,()]+?)\s*\)/gi, 'DATE($1)');
  return out;
}

/** json_each 成员判断（当前仅一处在用）→ JSON_CONTAINS。 */
function rewriteJsonEach(sql: string): string {
  return sql.replace(
    /EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+json_each\s*\(\s*([A-Za-z_][\w.]*)\s*\)\s+WHERE\s+json_each\.value\s*=\s*\?\s*\)/gi,
    'JSON_CONTAINS($1, JSON_QUOTE(?))',
  );
}

/**
 * json_array_length(X) → IF(JSON_TYPE(X) = 'ARRAY', JSON_LENGTH(X), 0)：MySQL 没有同名函数，
 * 不翻译会在运行时 500；且 JSON_LENGTH 对对象返回键数、对标量返回 1，而 SQLite 只认数组、
 * 其余返回 0，必须显式对齐非数组语义。调用形态都是单列参数（mcp_configs 能力计数）。
 */
function rewriteJsonArrayLength(sql: string): string {
  return sql.replace(
    /\bjson_array_length\s*\(\s*([A-Za-z_][\w.]*)\s*\)/gi,
    "IF(JSON_TYPE($1) = 'ARRAY', JSON_LENGTH($1), 0)",
  );
}

export function translateSqliteSql(sql: string): TranslatedSqliteSql {
  let out = sql;
  let kind: SqliteStatementKind = 'plain';

  // 三参数常量修饰符：datetime/date('now','localtime','+N days') → NOW()/CURDATE() 加 INTERVAL。
  out = out.replace(
    /\bdatetime\s*\(\s*'now'\s*,\s*'localtime'\s*,\s*'([+-]?\d+)\s+(second|minute|hour|day)s?'\s*\)/gi,
    (_match, amount, unit) => `DATE_ADD(NOW(), INTERVAL ${amount} ${unit.toUpperCase()})`,
  );
  out = out.replace(
    /\bdate\s*\(\s*'now'\s*,\s*'localtime'\s*,\s*'([+-]?\d+)\s+(second|minute|hour|day)s?'\s*\)/gi,
    (_match, amount, unit) => `DATE_ADD(CURDATE(), INTERVAL ${amount} ${unit.toUpperCase()})`,
  );
  // 先还原 now 常量，避免被后面的 date(X) 通用规则误当成普通参数。
  out = out.replace(/\bdatetime\s*\(\s*'now'\s*(?:,\s*'localtime'\s*)?\)/gi, 'NOW()');
  out = out.replace(/\bdate\s*\(\s*'now'\s*(?:,\s*'localtime'\s*)?\)/gi, 'CURDATE()');
  out = rewriteJuliandayAndDate(out);
  out = rewriteJsonEach(out);
  out = rewriteJsonArrayLength(out);
  out = out.replace(/\bCOLLATE\s+NOCASE\b/gi, 'COLLATE utf8mb4_general_ci');

  if (/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(out)) {
    out = out.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, 'INSERT IGNORE INTO');
    kind = 'insert_ignore';
  }
  if (/\bINSERT\s+OR\s+REPLACE\s+INTO\b/i.test(out)) {
    out = out.replace(/\bINSERT\s+OR\s+REPLACE\s+INTO\b/gi, 'REPLACE INTO');
    kind = 'replace';
  }

  // 从后往前处理 ON CONFLICT，保证索引不漂移；冲突目标可能含函数调用括号。
  const conflictRe = /\bON\s+CONFLICT\s*\(/gi;
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = conflictRe.exec(out))) {
    const open = match.index + match[0].length - 1;
    const close = matchingParen(out, open);
    if (close < 0) continue;
    const suffix = out.slice(close + 1);
    const doUpdate = suffix.match(/^\s*DO\s+UPDATE\s+SET\s+/i);
    const doNothing = suffix.match(/^\s*DO\s+NOTHING/i);
    if (!doUpdate && !doNothing) continue;
    const replacementEnd = close + 1 + (doUpdate ? doUpdate[0].length : doNothing![0].length);
    if (doUpdate) {
      replacements.push({ start: match.index, end: replacementEnd, text: 'ON DUPLICATE KEY UPDATE ' });
      kind = 'upsert';
    } else {
      // DO NOTHING 在 FOUND_ROWS 下与"插入成功"都返回 1，无法从 affectedRows 区分；
      // 改写为 INSERT IGNORE（重复=0、插入=1），与 SQLite 的 changes 口径一致。
      const insertAt = out.lastIndexOf('INSERT', match.index);
      const prefix = insertAt >= 0 ? out.slice(insertAt).match(/^INSERT\s+(?:OR\s+IGNORE\s+|OR\s+REPLACE\s+)?INTO\b/i) : null;
      if (insertAt < 0 || !prefix) continue;
      replacements.push({ start: insertAt, end: insertAt + prefix[0].length, text: 'INSERT IGNORE INTO' });
      replacements.push({ start: match.index, end: replacementEnd, text: '' });
      kind = 'insert_ignore';
    }
  }
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, replacement.start) + replacement.text + out.slice(replacement.end);
  }

  out = out.replace(/\bexcluded\.([A-Za-z_]\w*)/gi, 'VALUES($1)');
  // SQLite 的 CAST(... AS INTEGER) 在 MySQL 用 SIGNED。
  out = out.replace(/\bCAST\s*\(([^()]*?)\s+AS\s+INTEGER\s*\)/gi, 'CAST($1 AS SIGNED)');
  // 嵌套表达式（JSON_EXTRACT 等）无法用简单括号匹配：兜底替换所有 `AS INTEGER)`。
  out = out.replace(/\bAS\s+INTEGER\s*\)/gi, 'AS SIGNED)');
  return { sql: out, kind };
}
