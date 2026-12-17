/** Skills 资产：列表/增改/启停/删除/导入。 */
import { http } from '../../../shared/api/client';

export function listSkills(projectId: number | undefined) {
  return http.get('/skills', { params: { project_id: projectId } });
}

export function createSkill(payload: Record<string, unknown>) {
  return http.post('/skills', payload);
}

export function updateSkill(skillId: number, payload: Record<string, unknown>) {
  return http.put(`/skills/${skillId}`, payload);
}

export function deleteSkill(skillId: number) {
  return http.delete(`/skills/${skillId}`);
}

export function importSkills(form: FormData) {
  return http.post('/skills/import', form, { headers: { 'Content-Type': 'multipart/form-data' } });
}
