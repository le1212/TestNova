/** 会话实体数据访问：项目与组织列表（供 store 加载引导数据）。 */
import { http } from '../../../shared/api/client';

export async function fetchProjects(): Promise<any> {
  const { data } = await http.get('/projects');
  return data;
}

export async function fetchOrganizations(): Promise<any> {
  const { data } = await http.get('/organizations');
  return data;
}

export function listProjectRows() {
  return http.get('/projects');
}

/** 用户名密码登录：成功后由调用方写入令牌与会话。 */
export function login(payload: { username: string; password: string }) {
  return http.post<{ token: string; user: any }>('/auth/login', payload);
}
