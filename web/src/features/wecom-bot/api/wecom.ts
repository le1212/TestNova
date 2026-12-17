/** 企业微信机器人配置：机器人 CRUD、测试与立即分发。 */
import { http } from '../../../shared/api/client';

export function listWecomRobots() {
  return http.get('/wecom/robots');
}

export function createWecomRobot(payload: Record<string, unknown>) {
  return http.post('/wecom/robots', payload);
}

export function patchWecomRobot(robotId: number, patch: Record<string, unknown>) {
  return http.patch(`/wecom/robots/${robotId}`, patch);
}

export function deleteWecomRobot(robotId: number) {
  return http.delete(`/wecom/robots/${robotId}`);
}

export function testWecomRobot(robotId: number) {
  return http.post('/wecom/test-send', { robot_id: robotId });
}

export function dispatchWecomNow() {
  return http.post('/wecom/dispatch-now');
}
