/**
 * 前端错误文案唯一入口：服务端业务错误优先于网络错误文案。
 * 优先级：response.data.error > response.data.message > error.message > fallback。
 * 只负责取文案，不弹提示；调用方决定 message/setError。
 */
export function errorText(caughtError: unknown, fallback: string): string {
  const error = caughtError as {
    response?: { data?: { error?: string; message?: string } };
    message?: string;
  };
  return (
    error?.response?.data?.error
    || error?.response?.data?.message
    || error?.message
    || fallback
  );
}
