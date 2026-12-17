/** 需求原文阅读器数据访问：原型绑定、批注/评论与协作成员。 */
import { http } from '../../../shared/api/client';
import type { AnnotationComment, RequirementAnnotation } from '../../../entities/requirement';

export interface ReaderProtoLink {
  id: number;
  board_id: number | null;
  board_name: string;
  prototype_name: string;
  section_id: string;
  section_title: string;
  thumb_url?: string | null;
  image_url?: string | null;
}

export function readReaderPrototypeLinks(requirementId: number) {
  return http.get<ReaderProtoLink[]>('/prototypes/links', { params: { requirement_id: requirementId } });
}

export function readAnnotations(requirementId: number) {
  return http.get<RequirementAnnotation[]>(`/requirements/${requirementId}/annotations`);
}

export function deleteAnnotationAttachment(attachmentId: number) {
  return http.delete(`/requirements/annotation-attachments/${attachmentId}`);
}

export function readCollaborationMembers(projectId: number) {
  return http.get('/collaboration/members', { params: { project_id: projectId } });
}

export function readAnnotationComments(annotationId: number) {
  return http.get<AnnotationComment[]>(`/requirements/annotations/${annotationId}/comments`);
}

export function createAnnotation(requirementId: number, payload: {
  section_id: string;
  section_title: string;
  quote: string;
  prefix: string;
  suffix: string;
  start_offset: number;
  end_offset: number;
  color: string;
  note: string;
  attachments: number[];
}) {
  return http.post<RequirementAnnotation>(`/requirements/${requirementId}/annotations`, payload);
}

export function updateAnnotation(annotationId: number, patch: Record<string, unknown>) {
  return http.put(`/requirements/annotations/${annotationId}`, patch);
}

export function deleteAnnotation(annotationId: number) {
  return http.delete(`/requirements/annotations/${annotationId}`);
}

export function createAnnotationComment(annotationId: number, payload: {
  content: string;
  attachments: number[];
  reply_to_id: number | null;
}) {
  return http.post<AnnotationComment>(`/requirements/annotations/${annotationId}/comments`, payload);
}
