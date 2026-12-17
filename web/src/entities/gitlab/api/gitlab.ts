/** GitLab 变更回归数据访问：连接/仓库/规则、推送与候选、批次与门禁、同步设置。 */
import { http } from '../../../shared/api/client';

type RowId = number | string;

export function readGitlabOverview(projectId: number) {
  return http.get('/gitlab/overview', { params: { project_id: projectId } });
}

export function listGitlabRepos(projectId: number) {
  return http.get('/gitlab/repos', { params: { project_id: projectId } });
}

export function listGitlabConnections() {
  return http.get('/gitlab/connections');
}

export function listGitlabRules(projectId: number) {
  return http.get('/gitlab/rules', { params: { project_id: projectId } });
}

export function listGitlabPointPaths(projectId: number) {
  return http.get('/gitlab/point-paths', { params: { project_id: projectId } });
}

export function createGitlabPointPath(payload: any) {
  return http.post('/gitlab/point-paths', payload);
}

export function deleteGitlabPointPath(pointPathId: RowId) {
  return http.delete(`/gitlab/point-paths/${pointPathId}`);
}

export function getBatchAutomation(batchId: RowId) {
  return http.get(`/gitlab/batches/${batchId}/automation`);
}

export function runBatchAutomation(batchId: RowId) {
  return http.post(`/gitlab/batches/${batchId}/automation/run`, {});
}

export function readGitlabSettings() {
  return http.get('/gitlab/settings');
}

export function saveGitlabSettings(values: any) {
  return http.put('/gitlab/settings', values);
}

export function readGitlabProjectSettings(projectId: number) {
  return http.get('/gitlab/project-settings', { params: { project_id: projectId } });
}

export function saveGitlabProjectSettings(payload: any) {
  return http.put('/gitlab/project-settings', payload);
}

export function listGitlabSyncRuns(projectId: number, limit = 20) {
  return http.get('/gitlab/sync-runs', { params: { project_id: projectId, limit } });
}

export function listGitlabBatches(projectId: number) {
  return http.get('/gitlab/batches', { params: { project_id: projectId } });
}

export function getGitlabBatch(batchId: RowId) {
  return http.get(`/gitlab/batches/${batchId}`);
}

export function createGitlabBatch(payload: any) {
  return http.post('/gitlab/batches', payload);
}

export function createCoreGitlabBatch(payload: any) {
  return http.post('/gitlab/batches/core', payload);
}

export function listCoreBaselineCases(projectId: number, limit: number) {
  return http.get('/gitlab/core-baseline-cases', { params: { project_id: projectId, limit } });
}

export function listGitlabPushes(params: Record<string, unknown>) {
  return http.get('/gitlab/pushes', { params });
}

export function getGitlabPush(pushId: RowId) {
  return http.get(`/gitlab/pushes/${pushId}`);
}

export function analyzeGitlabPush(pushId: RowId) {
  return http.post(`/gitlab/pushes/${pushId}/analyze`);
}

export function bulkAnalyzeGitlabPushes(pushIds: RowId[]) {
  return http.post('/gitlab/pushes/bulk-analyze', { push_ids: pushIds });
}

export function patchGitlabCandidate(candidateId: RowId, status: string) {
  return http.patch(`/gitlab/candidates/${candidateId}`, { status });
}

export function bulkPatchGitlabCandidates(ids: RowId[], status: string) {
  return http.post('/gitlab/candidates/bulk', { ids, status });
}

export function listCandidatesByPushes(projectId: number | undefined, pushIds: RowId[]) {
  return http.post('/gitlab/candidates/by-pushes', { project_id: projectId, push_ids: pushIds });
}

export function createGitlabRepo(payload: any) {
  return http.post('/gitlab/repos', payload);
}

export function updateGitlabRepo(repoId: RowId, payload: any) {
  return http.put(`/gitlab/repos/${repoId}`, payload);
}

export function deleteGitlabRepo(repoId: RowId) {
  return http.delete(`/gitlab/repos/${repoId}`);
}

export function syncGitlabRepo(repoId: RowId) {
  return http.post(`/gitlab/repos/${repoId}/sync`);
}

export function syncGitlab(projectId: number) {
  return http.post('/gitlab/sync', { project_id: projectId });
}

export function createGitlabConnection(values: any) {
  return http.post('/gitlab/connections', values);
}

export function updateGitlabConnection(connectionId: RowId, values: any) {
  return http.put(`/gitlab/connections/${connectionId}`, values);
}

export function testGitlabConnection(connectionId: RowId) {
  return http.post(`/gitlab/connections/${connectionId}/test`);
}

export function deleteGitlabConnection(connectionId: RowId) {
  return http.delete(`/gitlab/connections/${connectionId}`);
}

export function listGitlabWebhookSecrets() {
  return http.get('/gitlab-webhook/webhook-secrets');
}

export function rotateGitlabWebhookSecret(recordId: RowId) {
  return http.post(`/gitlab-webhook/webhook-secrets/${recordId}/rotate`);
}

export function createGitlabRule(payload: any) {
  return http.post('/gitlab/rules', payload);
}

export function updateGitlabRule(ruleId: RowId, values: any) {
  return http.put(`/gitlab/rules/${ruleId}`, values);
}

export function deleteGitlabRule(ruleId: RowId) {
  return http.delete(`/gitlab/rules/${ruleId}`);
}
