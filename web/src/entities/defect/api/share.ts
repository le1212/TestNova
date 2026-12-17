/** 外部只读缺陷分享：公开读取与可选密码校验（不带登录态）。 */
import { http } from '../../../shared/api/client';

export function readSharedDefect(token: string) {
  return http.get(`/defects/share/${token}`);
}

export function verifySharedDefect(token: string, password: string) {
  return http.post(`/defects/share/${token}/verify`, { password });
}
