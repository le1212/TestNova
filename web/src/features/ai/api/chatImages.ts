/** 对话图片上传与删除。 */
import { http, upload } from '../../../shared/api/client';
import type { ChatImageRef } from '../lib/chatImages';

export async function uploadChatImage(file: File, projectId?: number, onProgress?: (_percent: number) => void): Promise<ChatImageRef> {
  const data = await upload('/ai/attachments', file, projectId ? { project_id: projectId } : undefined, { onProgress });
  return { id: Number(data.id), name: data.name, size: data.size, mime: data.mime };
}

export function deleteChatAttachment(attachmentId: number) {
  return http.delete(`/ai/attachments/${attachmentId}`);
}
