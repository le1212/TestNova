/** AI 解析抽屉的数据访问：技能列表与历史会话任务。 */
import { getWorkTask, listSkills, listWorkTasks } from '../../../entities/ai';

export async function fetchSkills(projectId: number) {
  const { data } = await listSkills(projectId);
  return data;
}

export async function fetchWorkTasks(projectId: number) {
  const { data } = await listWorkTasks(projectId);
  return data;
}

export async function fetchWorkTaskMessages(id: number) {
  const { data } = await getWorkTask(id);
  return data;
}
