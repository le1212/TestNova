/** 用例导航弹层数据访问：当前筛选序列的用例列表。 */
import { http } from '../../../shared/api/client';

export interface CaseNavItem {
  id: number;
  external_id: string | null;
  title: string;
  module_name: string | null;
  priority: string;
  status: string;
}

export async function fetchCaseNavItems(params: Record<string, unknown>): Promise<CaseNavItem[]> {
  const { data } = await http.get<CaseNavItem[]>('/cases/nav-list', { params });
  return data;
}
