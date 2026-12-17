/** 客户端幂等键：格式不合法返回 null（由调用方决定报错或忽略），任务型能力的创建入口共用。 */
const CLIENT_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function normalizeClientRequestId(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  const value = String(raw).trim();
  return CLIENT_REQUEST_ID_RE.test(value) ? value : null;
}
