/** 文本归一化（跨 AI 生成与用例复用共用的叶子工具）：去空白与常见中英文标点后转小写。 */
export function normalizeForMatch(value: string): string {
  return String(value || '').replace(/[\s，,。；;：:（）()【】\[\]\-—·、""'']/g, '').toLowerCase();
}
