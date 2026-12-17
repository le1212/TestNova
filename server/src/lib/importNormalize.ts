/**
 * 导入管线共用归一化工具：列名清洗、模块路径匹配与行级补丁映射。
 * 用例导入（caseImport）与缺陷导入（defectImport）共用，禁止在任一服务内复制实现。
 */

/** 全角转半角（含全角空格）。 */
export function toHalfWidth(value: string): string {
  return value
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ');
}

/** 原始单元格文本。 */
export function rawText(v: unknown): string {
  return String(v ?? '').trim();
}

/**
 * 字段名清洗：
 * - 去 UTF-8 BOM（Excel 另存的 CSV 常见）
 * - 全角转半角（（）→()、全角数字等）
 * - 去序号前缀（1. / 1、 / 1) / （1））
 * - 去尾部注释（（必填）/ (必填) / * / <必填>）
 */
export function cleanImportKey(raw: string): string {
  let text = rawText(raw).replace(/^\uFEFF+/, '');
  text = toHalfWidth(text);
  text = text.replace(/^[\s\d]+[\.、\)）:：]\s*/, '');
  text = text.replace(/\s*[（(【\[<*]+[^）)】\]>]*[）)】\]>]?\s*$/g, '');
  text = text.replace(/[*\s]+$/, '');
  return text.trim().toLowerCase().replace(/[\s\-_]+/g, '');
}

export type ImportPatches = Record<string | number, Record<string, any>> | undefined;

/** 沿模块路径查已有模块 ID；任一层缺失返回 null（试算阶段不建库）。 */
export function walkModulePath(moduleByKey: Map<string, number>, path: string): number | null {
  let parentId: number | null = null;
  for (const level of path.split('/')) {
    const hit = moduleByKey.get(`${parentId ?? ''}|${level}`);
    if (hit === undefined) return null;
    parentId = hit;
  }
  return parentId;
}

/** 行级补丁：只保留非负整数行号且值为对象的项。 */
export function normalizePatches(patches: ImportPatches): Map<number, Record<string, any>> {
  const result = new Map<number, Record<string, any>>();
  if (!patches || typeof patches !== 'object') return result;
  for (const [key, value] of Object.entries(patches)) {
    const index = Number(key);
    if (Number.isInteger(index) && index >= 0 && value && typeof value === 'object') result.set(index, value);
  }
  return result;
}
