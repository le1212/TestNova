/**
 * 轻量 glob：支持 `**`、`*`、`?`、字符类 `[abc]`/`[!abc]` 与一层或多层花括号 `{a,b}`。
 * 路径统一使用 `/`，大小写敏感（与 Git 路径语义一致）。空模式与非法模式不匹配任何路径。
 */

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '{' || char === '[' || char === '(') depth++;
    else if (char === '}' || char === ']' || char === ')') depth = Math.max(depth - 1, 0);
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** 花括号展开：{a,b} → a / b，支持嵌套。没有闭合括号时按字面量处理。 */
export function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{');
  if (open < 0) return [pattern];
  let depth = 0;
  let close = -1;
  for (let index = open; index < pattern.length; index++) {
    if (pattern[index] === '{') depth++;
    else if (pattern[index] === '}') {
      depth--;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < 0) return [pattern];
  const prefix = pattern.slice(0, open);
  const body = pattern.slice(open + 1, close);
  const suffix = pattern.slice(close + 1);
  return splitTopLevel(body, ',').flatMap((part) => expandBraces(prefix + part + suffix));
}

function compileSingle(pattern: string): RegExp | null {
  const source = pattern.trim();
  if (!source) return null;
  let out = '^';
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '*') {
      let end = index;
      while (source[end + 1] === '*') end++;
      const isDoubleStar = end > index;
      if (isDoubleStar && source[end + 1] === '/') {
        out += '(?:.*/)?';
        index = end + 1;
      } else if (isDoubleStar) {
        out += '.*';
        index = end;
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else if (char === '[') {
      let cursor = index + 1;
      let characterClass = '[';
      if (source[cursor] === '!' || source[cursor] === '^') {
        characterClass += '^';
        cursor++;
      }
      if (source[cursor] === ']') {
        characterClass += '\\]';
        cursor++;
      }
      let closed = false;
      for (; cursor < source.length; cursor++) {
        const current = source[cursor];
        if (current === ']') {
          closed = true;
          break;
        }
        if (current === '\\' || current === '^' || current === ']') characterClass += `\\${current}`;
        else characterClass += current;
      }
      if (!closed) {
        out += '\\[';
      } else {
        out += `${characterClass}]`;
        index = cursor;
      }
    } else {
      out += escapeRegex(char);
    }
  }
  out += '$';
  try {
    return new RegExp(out);
  } catch {
    return null;
  }
}

const cache = new Map<string, RegExp[]>();

function compiled(pattern: string): RegExp[] {
  if (cache.has(pattern)) return cache.get(pattern)!;
  const regexps = expandBraces(pattern).map(compileSingle).filter((item): item is RegExp => item !== null);
  cache.set(pattern, regexps);
  return regexps;
}

/** 路径是否命中任意一个 glob；模式以 `/` 结尾时等价于追加 `**`。 */
export function matchesGlob(path: string, pattern: string): boolean {
  const normalizedPath = String(path || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!normalizedPath) return false;
  const normalizedPattern = String(pattern || '').trim().replace(/\\/g, '/');
  if (!normalizedPattern) return false;
  const effective = normalizedPattern.endsWith('/') ? `${normalizedPattern}**` : normalizedPattern;
  return compiled(effective).some((regexp) => regexp.test(normalizedPath));
}

export function matchesAnyGlob(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesGlob(path, pattern));
}

/** 规则保存前的格式校验：空模式、无法展开的花括号、非法字符类都视为无效。 */
export function isValidGlob(pattern: string): boolean {
  const text = String(pattern || '').trim();
  if (!text) return false;
  const expanded = expandBraces(text);
  return expanded.length > 0 && expanded.every((item) => compileSingle(item) !== null);
}
