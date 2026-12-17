/** 原型实体数据访问：清单、导入/版本/同步、端归属与自动同步设置。 */
import { http, LONG_TIMEOUT_MS, upload } from '../../../shared/api/client';

export function listPrototypes<T = any>(projectId: number) {
  return http.get<T>('/prototypes', { params: { project_id: projectId } });
}

export function updatePrototype(prototypeId: number, payload: any) {
  return http.patch(`/prototypes/${prototypeId}`, payload);
}

export function deletePrototype(prototypeId: number) {
  return http.delete(`/prototypes/${prototypeId}`);
}

export function readProtoAutosync() {
  return http.get<{ hours: number }>('/settings/proto-autosync');
}

export function saveProtoAutosync(hours: number) {
  return http.put('/settings/proto-autosync', { hours });
}

export function uploadPrototypeZip(file: File, fields: Record<string, string | number>) {
  return upload('/prototypes/upload', file, fields);
}

export function uploadPrototypeImages(formData: FormData) {
  return http.post('/prototypes/upload', formData, { timeout: LONG_TIMEOUT_MS });
}

export function linkPrototype(payload: any) {
  return http.post('/prototypes/link', payload);
}

export function importPrototypesFigma(payload: any) {
  return http.post('/prototypes/import-figma', payload, { timeout: LONG_TIMEOUT_MS });
}

export function importPrototypesDir(payload: any) {
  return http.post('/prototypes/import-dir', payload, { timeout: LONG_TIMEOUT_MS });
}

export function uploadPrototypeVersion(prototypeId: number, formData: FormData) {
  return http.post(`/prototypes/${prototypeId}/version`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

export function importPrototypeVersionDir(prototypeId: number, payload: any) {
  return http.post(`/prototypes/${prototypeId}/version-dir`, payload);
}

export function syncPrototype(prototypeId: number) {
  return http.post(`/prototypes/${prototypeId}/sync`);
}

export function getPrototypeBoards<T = any>(prototypeId: number) {
  return http.get<T>(`/prototypes/${prototypeId}`);
}

export function listPrototypeLinks<T = any>(requirementId: number) {
  return http.get<T>('/prototypes/links', { params: { requirement_id: requirementId } });
}

export function createPrototypeBoardLink(payload: any) {
  return http.post('/prototypes/links', payload);
}

export function updatePrototypeLink(linkId: number, payload: any) {
  return http.patch(`/prototypes/links/${linkId}`, payload);
}

export function deletePrototypeLink(linkId: number) {
  return http.delete(`/prototypes/links/${linkId}`);
}

export function readConsistencyWalk<T = any>(
  params: { requirement_id: number; prototype_id: number },
  signal?: AbortSignal,
) {
  return http.get<T>('/prototypes/consistency-walk', { params, signal });
}

export function runConsistencyWalk<T = any>(payload: any) {
  return http.post<T>('/prototypes/consistency-walk', payload, { timeout: 300_000 });
}

export function readLatestDraftRequirementTask<T = any>(projectId: number) {
  return http.get<T>('/prototypes/draft-requirement/latest', { params: { project_id: projectId } });
}

export function startDraftRequirementTask<T = any>(payload: any) {
  return http.post<T>('/prototypes/draft-requirement/async', payload);
}

export function planDraftRequirement<T = any>(payload: any) {
  return http.post<T>('/prototypes/draft-requirement/plan', payload, { suppressErrorToast: true });
}

export function confirmDraftRequirement<T = any>(payload: any) {
  return http.post<T>('/prototypes/draft-requirement/confirm', payload, { suppressErrorToast: true });
}
