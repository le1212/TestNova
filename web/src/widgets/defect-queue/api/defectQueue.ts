/** 缺陷队列数据访问：列表/概览/看板、元数据、保存视图、批量操作、导出与软删除。 */
import { http } from '../../../shared/api/client';
import { readProjectDefectOverview } from '../../../entities/defect';

import type { AxiosRequestConfig } from 'axios';

export type FetchConfig = Pick<AxiosRequestConfig, 'signal'>;

export async function fetchDefectList(params: Record<string, unknown>, config: FetchConfig = {}) {
  const { data } = await http.get('/defects', { params, signal: config.signal });
  return data;
}

/** 转发实体公共 API：概览只保留一处请求定义（含失败不弹全局 toast 的口径）。 */
export async function fetchDefectOverview(projectId: number, config: FetchConfig = {}) {
  // 调用方传入的都是真实 AbortSignal；AxiosRequestConfig 的类型面更宽，这里收窄即可。
  const { data } = await readProjectDefectOverview(projectId, config.signal as AbortSignal | undefined);
  return data;
}

export async function fetchDefectBoard(params: Record<string, unknown>, config: FetchConfig = {}) {
  const { data } = await http.get('/defects/board', { params, signal: config.signal });
  return data;
}

/** 转发实体公共 API：元数据只保留一处请求定义。 */
export async function fetchDefectQueueMeta(projectId: number, config: FetchConfig = {}) {
  const { data } = await http.get('/defects/meta', { params: { project_id: projectId }, signal: config.signal });
  return data;
}

export async function fetchDefectViews(projectId: number, config: FetchConfig = {}) {
  const { data } = await http.get('/defects/views', { params: { project_id: projectId }, signal: config.signal });
  return data;
}

export async function createDefectView(payload: Record<string, unknown>) {
  const { data } = await http.post('/defects/views', payload);
  return data;
}

export async function updateDefectView(viewId: number, payload: Record<string, unknown>) {
  const { data } = await http.patch(`/defects/views/${viewId}`, payload);
  return data;
}

export async function deleteDefectView(viewId: number) {
  const { data } = await http.delete(`/defects/views/${viewId}`);
  return data;
}

export async function batchUpdateDefects(payload: Record<string, unknown>) {
  const { data } = await http.patch('/defects/batch', payload);
  return data;
}

export async function batchTransitionDefects(payload: Record<string, unknown>) {
  const { data } = await http.post('/defects/batch/transition', payload);
  return data;
}

export async function exportDefectsBlob(params: Record<string, unknown>) {
  const response = await http.get('/defects/export', { params, responseType: 'blob' });
  return response.data as Blob;
}

export async function deleteDefectRecord(id: number) {
  const { data } = await http.delete(`/defects/${id}`);
  return data;
}

export async function restoreDefectRecord(id: number) {
  const { data } = await http.post(`/defects/${id}/restore`);
  return data;
}
