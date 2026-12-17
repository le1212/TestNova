/** 悬浮 Agent 抽屉页面级数据：按用例 id 读取轻量详情。 */
import { http } from '../../../shared/api/client';

export function getCaseBrief(caseId: number) {
  return http.get(`/cases/${caseId}`);
}
