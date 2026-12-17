/** 缺陷实体数据访问：表单载荷组装与元数据读取。 */
import { http } from '../../../shared/api/client';
import { formatDate } from '../../../shared/lib/date';
import type { DefectAttachment, DefectFormValues } from '../model/types';

export function labelsFromInput(value?: string): string[] {
  return (value || '').split(/[，,]/).map((item) => item.trim()).filter(Boolean);
}

export function attachmentPayload(items: DefectAttachment[]) {
  return items.map(({ uid, name, stored_name, size, mime }) => ({ uid, name, stored_name, size, mime }));
}

export function evidenceFormValues(snapshot: any = {}) {
  const environment = snapshot.environment || {};
  return {
    precondition: snapshot.precondition || '',
    test_data: snapshot.test_data || '',
    steps: Array.isArray(snapshot.steps) ? snapshot.steps.join('\n') : String(snapshot.steps || ''),
    expected: snapshot.expected || '',
    actual: snapshot.actual || '',
    remark: snapshot.remark || '',
    os: environment.os || '',
    browser: environment.browser || '',
    device: environment.device || '',
    build_version: environment.build_version || '',
    module_id: snapshot.module_id || undefined,
    root_cause: snapshot.root_cause || '',
    fix_note: snapshot.fix_note || '',
    verification_result: snapshot.verification_result || '',
  };
}

export function evidenceSnapshot(values: any, previous: any = {}) {
  return {
    ...previous,
    precondition: values.precondition || '',
    test_data: values.test_data || '',
    steps: String(values.steps || '').split(/\r?\n/).map((step: string) => step.trim()).filter(Boolean),
    expected: values.expected || '',
    actual: values.actual || '',
    remark: values.remark || '',
    environment: {
      ...(previous.environment || {}),
      os: values.os || '',
      browser: values.browser || '',
      device: values.device || '',
      build_version: values.build_version || '',
    },
    module_id: values.module_id || null,
    root_cause: values.root_cause || '',
    fix_note: values.fix_note || '',
    verification_result: values.verification_result || '',
  };
}

export function createDefectPayload(projectId: number, values: DefectFormValues, attachments: DefectAttachment[], context: Record<string, unknown> = {}) {
  const {
    precondition, test_data, steps, expected, actual, remark, os, browser, device, build_version,
    module_id, root_cause, fix_note, verification_result, labels, ...fields
  } = values;
  return {
    ...fields,
    ...context,
    target_fix_date: values.target_fix_date ? formatDate(values.target_fix_date, 'YYYY-MM-DD') : null,
    project_id: projectId,
    labels: labelsFromInput(labels),
    snapshot: {
      precondition,
      test_data,
      steps: steps.split(/\r?\n/).map((step) => step.trim()).filter(Boolean),
      expected,
      actual,
      remark,
      environment: { os, browser, device, build_version },
      module_id: module_id || null,
      root_cause: root_cause || '',
      fix_note: fix_note || '',
      verification_result: verification_result || '',
      attachments: attachmentPayload(attachments),
    },
  };
}

export async function fetchDefectMeta(projectId: number) {
  const { data } = await http.get('/defects/meta', { params: { project_id: projectId } });
  return data;
}

/** 项目内缺陷搜索（协作任务关联缺陷用）。 */
export function searchProjectDefects(projectId: number, keyword: string, pageSize = 20) {
  return http.get('/defects', { params: { project_id: projectId, keyword, page_size: pageSize } });
}

/** 项目维度缺陷概览（概览页卡片）。 */
export function readProjectDefectOverview(projectId: number, signal?: AbortSignal) {
  return http.get('/defects/overview', {
    params: { project_id: projectId },
    signal,
    // 项目概览页把此统计当附属卡片显示；失败不应弹全局 toast，更不应妨碍主概览。
    suppressErrorToast: true,
  });
}

/** 流转选项元数据（项目可选）。 */
export function readDefectMeta(projectId?: number | null) {
  return http.get('/defects/meta', { params: projectId ? { project_id: projectId } : {} });
}

/** 缺陷状态流转（静默错误，由调用方就地提示）。 */
export function transitionDefect(defectId: number, payload: Record<string, unknown>) {
  return http.post(`/defects/${defectId}/transitions`, payload, { suppressErrorToast: true });
}
