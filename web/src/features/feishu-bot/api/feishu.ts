/** 飞书机器人配置：配置/会话/绑定/消息/测试与模拟。 */
import { http } from '../../../shared/api/client';

export function getFeishuConfig() {
  return http.get('/feishu/config');
}

export function listFeishuChats() {
  return http.get('/feishu/chats');
}

export function listFeishuBindings() {
  return http.get('/feishu/bindings');
}

export function listFeishuMessages(page: number) {
  return http.get('/feishu/messages', { params: { page, page_size: 20 } });
}

export function updateFeishuConfig(payload: Record<string, unknown>) {
  return http.put('/feishu/config', payload);
}

export function createFeishuBinding(payload: Record<string, unknown>) {
  return http.post('/feishu/bindings', payload);
}

export function patchFeishuBinding(bindingId: number, patch: Record<string, unknown>) {
  return http.patch(`/feishu/bindings/${bindingId}`, patch);
}

export function deleteFeishuBinding(bindingId: number) {
  return http.delete(`/feishu/bindings/${bindingId}`);
}

export function testFeishuSend(chatId: string) {
  return http.post('/feishu/test-send', { chat_id: chatId, content: '测试管理系统的飞书机器人连通性测试。' });
}

export function simulateFeishuMessage(chatId: string, content: string) {
  return http.post('/feishu/simulate', { chat_id: chatId, content });
}
