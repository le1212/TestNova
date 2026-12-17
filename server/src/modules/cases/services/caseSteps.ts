/** 用例步骤的纯文本规范化：不依赖数据库与导入管线，供路由、服务与测试共用。 */

/** 去掉行首的序号/项目符号，保留步骤正文。 */
export function stripStepIndex(line: string): string {
  return line.replace(/^\s*(?:\d{1,2}[.、)）]|[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩]|第\s*\d+\s*步[：:.、]?\s*|-\s+)/, '').trim();
}

/** 数组按项清洗；字符串按行拆分；空项丢弃。 */
export function splitSteps(steps: any): string[] {
  if (Array.isArray(steps)) return steps.map((step) => stripStepIndex(String(step))).filter(Boolean);
  if (steps === null || steps === undefined) return [];
  return String(steps)
    .split(/\r?\n/)
    .map((line) => stripStepIndex(line))
    .filter(Boolean);
}

/** 兼容数据库 JSON 文本与已解析数组两种形态，统一清洗为步骤数组。 */
export function normalizeSteps(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      return splitSteps(JSON.parse(trimmed));
    } catch {
      return splitSteps(trimmed);
    }
  }
  return splitSteps(value);
}

/** 比较两组步骤（任一侧可传 JSON 文本或数组），用于修改检测。 */
export function sameSteps(left: unknown, right: string[]): boolean {
  const current = normalizeSteps(left);
  return current.length === right.length && current.every((step, index) => step === right[index]);
}
