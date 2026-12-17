/** 自动化定时任务数据访问：CRUD、启停、立即执行与下次时间预览。 */
import { http } from '../../../shared/api/client';

export function listAutomationSchedules(projectId: number) {
  return http.get('/automation/schedules', { params: { project_id: projectId } });
}

export function createAutomationSchedule(payload: Record<string, unknown>) {
  return http.post('/automation/schedules', payload);
}

export function updateAutomationSchedule(scheduleId: number, payload: Record<string, unknown>) {
  return http.put(`/automation/schedules/${scheduleId}`, payload);
}

export function toggleAutomationSchedule(scheduleId: number) {
  return http.post(`/automation/schedules/${scheduleId}/toggle`);
}

export function runAutomationScheduleNow(scheduleId: number) {
  return http.post(`/automation/schedules/${scheduleId}/run-now`);
}

export function deleteAutomationSchedule(scheduleId: number) {
  return http.delete(`/automation/schedules/${scheduleId}`);
}

export function previewAutomationSchedule(payload: Record<string, unknown>) {
  return http.post('/automation/schedules/preview', payload);
}
