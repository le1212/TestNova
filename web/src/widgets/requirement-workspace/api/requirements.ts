/** 需求工作台数据访问：文档 CRUD/删除影响、需求点 CRUD/流转、测试点读模型、导入导出与原文生成。 */
import { http } from '../../../shared/api/client';
import type {
  PersistedTestPoint,
  RequirementDeleteImpact,
  RequirementDeleteResult,
  RequirementDocument,
  RequirementDocumentForm,
  RequirementImportPreview,
  RequirementOutlinePreview,
  RequirementOutlineSummary,
  RequirementPoint,
  RequirementPointForm,
  RequirementPointInput,
  RequirementPointStatus,
} from '../../../entities/requirement';

export interface ImportConfirmResponse {
  id: number;
  name: string;
  imported: number;
  duplicate_codes?: string[];
}

export interface ImportStructureTaskView {
  id: number;
  status: 'running' | 'succeeded' | 'failed' | 'canceled';
  error: string | null;
  failures: string[];
  points: RequirementPointInput[] | null;
  preview: { name: string; source_file?: string; raw_content: string; points: RequirementPointInput[] } | null;
  consumed: boolean;
}

export function previewRawOutline(rawContent: string) {
  return http.post<RequirementOutlinePreview>('/requirements/raw-outline-preview', { raw_content: rawContent });
}

export function listDocuments(projectId: number) {
  return http.get<RequirementDocument[]>('/requirements', { params: { project_id: projectId, lite: 1 } });
}

export function readRequirementDocument(docId: number) {
  return http.get<RequirementDocument>(`/requirements/${docId}`);
}

export function updateRequirementDocument(docId: number, values: RequirementDocumentForm) {
  return http.put<{ raw_changed: boolean; outline: RequirementOutlineSummary | null }>(`/requirements/${docId}`, values);
}

export function createRequirementDocument(values: RequirementDocumentForm & { project_id?: number }) {
  return http.post<{ outline: RequirementOutlineSummary | null }>('/requirements', values);
}

export function deleteRequirementDocument(docId: number, deleteCases: boolean) {
  return http.delete<RequirementDeleteResult>(`/requirements/${docId}`, {
    params: deleteCases ? { delete_cases: 1 } : undefined,
  });
}

export function readRequirementDeleteImpact(docId: number) {
  return http.get<RequirementDeleteImpact>(`/requirements/${docId}/delete-impact`, {
    suppressErrorToast: true,
    timeout: 5000,
  });
}

export function listRequirementPoints(docId: number) {
  return http.get<RequirementPoint[]>(`/requirements/${docId}/points`);
}

export function createRequirementPoint(docId: number, values: RequirementPointForm) {
  return http.post(`/requirements/${docId}/points`, values);
}

export function updateRequirementPoint(pointId: number, values: RequirementPointForm) {
  return http.put(`/requirements/points/${pointId}`, values);
}

export function deleteRequirementPoint(pointId: number) {
  return http.delete(`/requirements/points/${pointId}`);
}

export function updateRequirementPointStatus(pointId: number, status: string) {
  return http.patch(`/requirements/points/${pointId}/status`, { status });
}

export function batchUpdateRequirementPointStatus(ids: number[], status: RequirementPointStatus) {
  return http.patch('/requirements/points/batch-status', { ids, status });
}

export function listRequirementPrototypeLinks(requirementId: number) {
  return http.get<Array<{ prototype_id: number }>>('/prototypes/links', { params: { requirement_id: requirementId } });
}

export function listTestPoints(projectId: number | undefined, requirementId: number, pointId?: number) {
  return http.get<PersistedTestPoint[]>('/testpoints', {
    params: {
      project_id: projectId,
      requirement_id: requirementId,
      ...(pointId != null ? { requirement_point_id: pointId } : {}),
    },
  });
}

export function readLatestImportStructureTask() {
  return http.get<{ task: ImportStructureTaskView | null }>('/requirements/import-structure/tasks/latest');
}

export function readImportStructureTask(taskId: number) {
  return http.get<ImportStructureTaskView>(`/ai/extract-requirement-points/tasks/${taskId}`);
}

export function importRequirementPreview(file: File, projectId: number | undefined) {
  const form = new FormData();
  form.append('file', file);
  form.append('project_id', String(projectId));
  return http.post<RequirementImportPreview>('/requirements/import-preview', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

export function confirmRequirementImport(payload: {
  project_id: number | undefined;
  name: string;
  source_file?: string;
  raw_content?: string;
  points: RequirementPointInput[];
}) {
  return http.post<ImportConfirmResponse>('/requirements/import-confirm', payload);
}

export function startImportStructure(payload: {
  project_id: number | undefined;
  name: string;
  source_file?: string;
  raw_content?: string;
  points: RequirementPointInput[];
}) {
  return http.post<{ task_id: number }>('/requirements/import-structure/async', payload, { timeout: 30000 });
}

export function exportRequirement(docId: number, format: string) {
  return http.post<Blob>('/requirements/export', { requirement_id: docId, format }, { responseType: 'blob' });
}

export function generateRawFromPoints(docId: number) {
  return http.post<{ raw_content: string; section_count: number }>(`/requirements/${docId}/raw-from-points`, {});
}
