/** 登录回跳地址校验：只接受站内相对路径，防止被构造成外链跳转（含浏览器把 /\ 归一化为 // 的变体）。 */
export function safeRedirectTarget(value: string | null | undefined): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  return value;
}

/** 当前页面地址（路径 + 查询串），用作登录后的回跳目标。 */
export function currentLocationTarget(): string {
  return `${window.location.pathname}${window.location.search}`;
}
