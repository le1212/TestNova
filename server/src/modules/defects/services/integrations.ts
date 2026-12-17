/** 缺陷集成用例：分享链接、禅道同步、AI 建议、质量检查与回归验证。 */
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ApiError } from '../../../errors.js';
import { now } from '../../../db.js';
import { hasPermissionAsync } from '../../../rbac.js';
import * as defectsRepo from '../repositories/index.js';
import { logAudit } from '../../platform/public.js';
import { buildCapabilityContext } from '../../ai/index.js';
import { getSecretBox } from '../../../lib/secretBox.js';
import { testZentaoConnection, type ZentaoConnection } from './zentao.js';
import { syncFromZentao, syncToZentao } from './zentaoOrchestrator.js';
import { latestDecisionRun, recordDecisionRun, decisionRunStaleReason } from '../../decisions/index.js';
import { getDecisionConfig, DecisionError, decide } from '../../../ai/decisionEngine.js';
import {
  DEFECT_QUALITY_SCENARIO, buildDefectQualityState, countFindings,
  defectQualityQuestions, defectQualitySourceHash, interpretDefectQuality,
} from '../../../ai/decisionScenarios.js';
import { readCapability, runCapability, CapabilityError } from '../../../ai/capabilities/index.js';
import {
  createDefectRegressionRound, listDefectRegressionRounds,
  regressionEligibleCases,
} from './regression.js';
import { getDefectDetail } from './detail.js';
import { fail, errorMessage, recordFieldChanges, requireDefect, type DefectActor } from './shared.js';

/* ---------------- 分享 ---------------- */

async function publicSharePayload(share: defectsRepo.DefectRow): Promise<any | null> {
  const detail = await getDefectDetail(share.defect_id);
  if (!detail) return null;
  return {
    defect_no: detail.defect_no,
    title: detail.title,
    description: detail.description,
    severity: detail.severity,
    priority: detail.priority,
    status: detail.status,
    defect_type: detail.defect_type,
    environment: detail.environment,
    project_name: detail.project_name,
    created_at: detail.created_at,
    updated_at: detail.updated_at,
    cases: detail.cases,
    requirements: detail.requirements,
    versions: detail.versions,
  };
}

function shareTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function getSharedDefect(token: string): Promise<{ defect: any }> {
  const share = await defectsRepo.findLiveShareByTokenHash(shareTokenHash(token));
  if (!share) fail(404, '分享链接不存在或已失效');
  if (share.password_hash) fail(401, '该分享需要访问密码');
  return { defect: await publicSharePayload(share) };
}

export async function verifySharedDefect(token: string, password: unknown): Promise<{ defect: any }> {
  const share = await defectsRepo.findLiveShareByTokenHash(shareTokenHash(token));
  if (!share) fail(404, '分享链接不存在或已失效');
  if (share.password_hash && !bcrypt.compareSync(String(password || ''), share.password_hash)) {
    fail(401, '分享密码错误');
  }
  return { defect: await publicSharePayload(share) };
}

export async function listDefectShares(actor: DefectActor, defectId: number): Promise<{ shares: any[] }> {
  await requireDefect(actor, 'bug.read', defectId);
  return { shares: await defectsRepo.listDefectShares(defectId) };
}

export async function createDefectShare(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  const defect = await requireDefect(actor, 'bug.read', defectId);
  const token = randomBytes(24).toString('base64url');
  const password = String(body?.password || '').trim();
  const expiresAt = body?.expires_at || null;
  await defectsRepo.insertDefectShare({
    defectId: defect.id,
    tokenHash: shareTokenHash(token),
    expiresAt,
    passwordHash: password ? bcrypt.hashSync(password, 10) : null,
    createdByUserId: actor?.id || null,
  });
  return { token, url: `/api/defects/share/${token}`, expires_at: expiresAt };
}

export async function revokeDefectShare(shareId: number): Promise<{ ok: true }> {
  const changes = await defectsRepo.revokeDefectShare(shareId, now());
  if (!changes) fail(404, '分享链接不存在');
  return { ok: true };
}

/* ---------------- 禅道 ---------------- */

/**
 * 禅道地址安全校验（SSRF 面）：解析 host 后拒绝环回/私网/链路本地/元数据端。
 * 内网禅道接入需求出现时，改走环境变量白名单（TCM_ZENTAO_ALLOW_PRIVATE=1 显式放开）。
 */
function assertSafeZentaoBaseUrl(baseUrl: string): void {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    throw new Error('禅道地址格式不正确');
  }
  if (process.env.TCM_ZENTAO_ALLOW_PRIVATE === '1') return;
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (bareHost === 'localhost' || bareHost === '0.0.0.0' || bareHost === '::1' || bareHost.endsWith('.local') || bareHost.endsWith('.internal')) {
    throw new Error('禅道地址不允许指向本机或内部主机名（如需内网接入请联系管理员配置白名单）');
  }
  const ipv4 = bareHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    const privateBlocked = a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    if (privateBlocked) throw new Error('禅道地址不允许指向内网/保留 IP 段（如需内网接入请联系管理员配置白名单）');
  }
}

function connectionView(row: any): Record<string, unknown> {
  return {
    id: row.id,
    project_id: row.project_id,
    base_url: row.base_url,
    api_code: row.api_code,
    has_api_key: true,
    product_id: row.product_id,
    enabled: Number(row.enabled) === 1,
    last_synced_at: row.last_synced_at,
    last_sync_status: row.last_sync_status,
    last_error: row.last_error,
  };
}

async function requireProjectAccess(actor: DefectActor, projectId: number, permission: string): Promise<void> {
  if (!projectId || !actor || !(await hasPermissionAsync(actor.id, permission, projectId))) {
    fail(403, 'permission_denied', { permission });
  }
}

export async function getZentaoConnection(actor: DefectActor, rawProjectId: unknown): Promise<any> {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireProjectAccess(actor, projectId, 'bug.read');
  const row = await defectsRepo.findZentaoConnection(projectId);
  return row ? connectionView(row) : null;
}

export async function saveZentaoConnection(actor: DefectActor, body: Record<string, any>): Promise<any> {
  const projectId = Number(body?.project_id);
  const baseUrl = String(body?.base_url || '').trim().replace(/\/+$/, '');
  const apiCode = String(body?.api_code || '').trim();
  const apiKey = String(body?.api_key || '').trim();
  const productId = Number(body?.product_id);
  if (!projectId || !baseUrl || !apiCode || !productId) fail(400, '地址、应用代号、产品 ID 均必填');
  if (!/^https?:\/\//.test(baseUrl)) fail(400, '禅道地址必须以 http(s):// 开头');
  try {
    assertSafeZentaoBaseUrl(baseUrl);
  } catch (error: unknown) {
    fail(400, errorMessage(error, '禅道地址不安全'));
  }
  await requireProjectAccess(actor, projectId, 'bug.assign');
  const existing = await defectsRepo.findZentaoConnection(projectId);
  if (existing?.id && !apiKey) {
    await defectsRepo.updateZentaoConnection({ id: existing.id, baseUrl, apiCode, productId, updatedAt: now() });
    logAudit(actor?.display_name || actor?.username, 'zentao_connection_update', `project:${projectId}`, `产品 ${productId}`);
  } else {
    if (!apiKey) fail(400, '应用密钥必填（首次配置必须填写）');
    const encrypted = getSecretBox().encrypt(apiKey);
    if (existing?.id) {
      await defectsRepo.updateZentaoConnection({ id: existing.id, baseUrl, apiCode, productId, apiKeyEncrypted: encrypted, updatedAt: now() });
      logAudit(actor?.display_name || actor?.username, 'zentao_connection_update', `project:${projectId}`, `产品 ${productId}`);
    } else {
      await defectsRepo.insertZentaoConnection({
        projectId,
        baseUrl,
        apiCode,
        apiKeyEncrypted: encrypted,
        productId,
        createdByUserId: actor?.id || null,
      });
      logAudit(actor?.display_name || actor?.username, 'zentao_connection_create', `project:${projectId}`, `产品 ${productId}`);
    }
  }
  return connectionView(await defectsRepo.findZentaoConnection(projectId));
}

export async function testZentaoConnectionForActor(actor: DefectActor, body: Record<string, any>): Promise<any> {
  const projectId = Number(body?.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireProjectAccess(actor, projectId, 'bug.assign');
  const row = await defectsRepo.findZentaoConnection(projectId);
  if (!row) fail(404, '尚未配置禅道连接');
  return testZentaoConnection(row as unknown as ZentaoConnection);
}

export async function deleteZentaoConnectionForActor(actor: DefectActor, rawProjectId: unknown): Promise<{ ok: true }> {
  const projectId = Number(rawProjectId);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireProjectAccess(actor, projectId, 'bug.assign');
  await defectsRepo.deleteZentaoConnection(projectId);
  logAudit(actor?.display_name || actor?.username, 'zentao_connection_delete', `project:${projectId}`, '');
  return { ok: true };
}

export async function syncZentaoPull(actor: DefectActor, body: Record<string, any>): Promise<any> {
  const projectId = Number(body?.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireProjectAccess(actor, projectId, 'bug.assign');
  try {
    return await syncFromZentao(projectId, { full: body?.full === true });
  } catch (error: unknown) {
    fail(400, errorMessage(error, '拉取同步失败'));
  }
}

export async function syncZentaoPush(actor: DefectActor, body: Record<string, any>): Promise<any> {
  const projectId = Number(body?.project_id);
  if (!projectId) fail(400, '缺少项目 ID');
  await requireProjectAccess(actor, projectId, 'bug.assign');
  const targetDefectId = body?.defect_id != null ? Number(body.defect_id) : undefined;
  if (targetDefectId !== undefined && (!Number.isFinite(targetDefectId) || targetDefectId <= 0)) {
    fail(400, '缺陷 ID 不正确');
  }
  try {
    return await syncToZentao(projectId, targetDefectId);
  } catch (error: unknown) {
    fail(400, errorMessage(error, '推送同步失败'));
  }
}

/* ---------------- AI ---------------- */

function capabilityContextFor(actor: DefectActor, payload: Record<string, unknown>): any {
  return buildCapabilityContext(actor!, payload as Record<string, unknown>);
}

function translateCapabilityError(error: unknown): never {
  if (error instanceof CapabilityError) {
    throw new ApiError(error.status, error.message, { error: error.message, code: error.code });
  }
  console.error('[ai-capability] unexpected failure', error);
  fail(500, 'AI 能力执行失败，请稍后重试');
}

export async function readDefectAiSummary(actor: DefectActor, defectId: number): Promise<any> {
  try {
    const result = await readCapability('defect-summary', { defect_id: defectId }, capabilityContextFor(actor, { defect_id: defectId }));
    return result.data;
  } catch (error: unknown) {
    translateCapabilityError(error);
  }
}

export async function generateDefectAiSummary(actor: DefectActor, defectId: number): Promise<any> {
  try {
    const result = await runCapability('defect-summary', { defect_id: defectId }, capabilityContextFor(actor, { defect_id: defectId }));
    return result.data;
  } catch (error: unknown) {
    translateCapabilityError(error);
  }
}

export async function draftDefectAi(actor: DefectActor, defectId: number): Promise<any> {
  try {
    const result = await runCapability('defect-draft', { defect_id: defectId }, capabilityContextFor(actor, { defect_id: defectId }));
    return result.data;
  } catch (error: unknown) {
    translateCapabilityError(error);
  }
}

export async function applyDefectAiSuggestion(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  const current = await requireDefect(actor, 'bug.assign', defectId);
  const fields = body?.fields || {};
  const before = { title: current.title, description: current.description, severity: current.severity, priority: current.priority };
  const next = {
    title: fields.title === undefined ? current.title : String(fields.title).trim(),
    description: fields.description === undefined ? current.description : String(fields.description),
    severity: fields.severity || current.severity,
    priority: fields.priority || current.priority,
  };
  await defectsRepo.updateDefectAiFields({
    id: defectId,
    title: next.title,
    description: next.description,
    severity: next.severity,
    priority: next.priority,
    updatedAt: now(),
  });
  if (body?.suggestion_id) {
    await defectsRepo.markDefectSuggestionApplied({
      suggestionId: Number(body.suggestion_id),
      defectId,
      userId: actor?.id || null,
      appliedAt: now(),
    });
  }
  await recordFieldChanges(defectId, actor?.id, 'ai_applied', before, next);
  return await getDefectDetail(defectId);
}

/* ---------------- 质量检查 ---------------- */

function qualityInput(detail: any) {
  return {
    defect_no: detail.defect_no,
    title: detail.title,
    severity: detail.severity,
    priority: detail.priority,
    description: detail.description,
    snapshot: {
      steps: detail.snapshot?.steps,
      expected: detail.snapshot?.expected,
      actual: detail.snapshot?.actual,
      precondition: detail.snapshot?.precondition,
    },
  };
}

export async function getDefectQualityCheck(actor: DefectActor, defectId: number): Promise<any> {
  const detail = await getDefectDetail(defectId);
  if (!detail) fail(404, 'defect_not_found');
  await requireDefect(actor, 'bug.read', defectId);
  const run = await latestDecisionRun('defect', defectId, DEFECT_QUALITY_SCENARIO.id);
  const cfg = getDecisionConfig();
  const staleReason = run ? decisionRunStaleReason(run, DEFECT_QUALITY_SCENARIO.version, defectQualitySourceHash(qualityInput(detail))) : null;
  return {
    run: run ? { ...run, findings: run.output.findings || [], answers: run.output.answers || {} } : null,
    stale: staleReason !== null,
    stale_reason: staleReason,
    available: cfg.enabled,
  };
}

export async function runDefectQualityCheck(actor: DefectActor, defectId: number): Promise<any> {
  const detail = await getDefectDetail(defectId);
  if (!detail) fail(404, 'defect_not_found');
  await requireDefect(actor, 'bug.read', defectId);
  try {
    const cfg = getDecisionConfig();
    const input = qualityInput(detail);
    const state = buildDefectQualityState(input);
    const sourceHash = defectQualitySourceHash(input);
    const result = await decide(state, defectQualityQuestions());
    const findings = interpretDefectQuality(result.answers, {
      declaredSeverity: detail.severity || '',
      minConfidence: cfg.min_confidence,
    });
    const runId = await recordDecisionRun({
      scenario: DEFECT_QUALITY_SCENARIO.id,
      scenarioVersion: DEFECT_QUALITY_SCENARIO.version,
      projectId: detail.project_id,
      entityType: 'defect',
      entityId: defectId,
      stateSnapshot: state,
      sourceHash,
      output: { findings, answers: result.answers },
      model: result.model,
      latencyMs: result.latency_ms,
      inputTokens: result.usage.input_tokens,
      outputTokens: result.usage.output_tokens,
      createdByUserId: actor?.id,
    });
    const counts = countFindings(findings);
    logAudit(actor?.display_name || actor?.username, 'decision_defect_quality_check', `defect:${defectId}`, `生成 ${findings.length} 项检查（${counts.suggestion} 项建议 / ${counts.review} 项待人工确认）`);
    return {
      run_id: runId,
      scenario_version: DEFECT_QUALITY_SCENARIO.version,
      findings,
      model: result.model,
      latency_ms: result.latency_ms,
      usage: result.usage,
      created_at: await defectsRepo.findDecisionRunCreatedAt(runId),
    };
  } catch (error: unknown) {
    if (error instanceof DecisionError && error.code === 'not_configured') {
      fail(409, error.message);
    }
    fail(502, errorMessage(error, '质量检查失败'));
  }
}

/* ---------------- 回归验证 ---------------- */

export async function getDefectRegressionCases(actor: DefectActor, defectId: number): Promise<any> {
  await requireDefect(actor, 'bug.read', defectId);
  return { cases: await regressionEligibleCases(defectId) };
}

export async function createDefectRegression(actor: DefectActor, defectId: number, body: Record<string, any>): Promise<any> {
  const defect = await requireDefect(actor, 'bug.read', defectId);
  if (!actor || !await hasPermissionAsync(actor.id, 'execution.write', defect.project_id)) {
    fail(403, 'permission_denied', { permission: 'execution.write' });
  }
  try {
    const result = await createDefectRegressionRound({
      defectId: defect.id,
      projectId: defect.project_id,
      userId: actor!.id,
      userName: actor?.display_name || actor?.username || '',
      caseIds: Array.isArray(body?.case_ids) ? body.case_ids.map(Number).filter(Number.isFinite) : undefined,
      scopeEndpoints: Array.isArray(body?.scope_endpoints) ? body.scope_endpoints.map(Number).filter(Boolean) : [],
      versionId: body?.version_id ? Number(body.version_id) : null,
      goal: body?.goal ? String(body.goal) : undefined,
    });
    logAudit(actor?.display_name || actor?.username, 'defect_regression_create', `defect:${defect.id}`, `回归轮次 #${result.round_id}，${result.case_count} 条用例`);
    return result;
  } catch (error: unknown) {
    fail(400, errorMessage(error, '发起回归验证失败'));
  }
}

export async function getDefectRegressionRounds(actor: DefectActor, defectId: number): Promise<any> {
  await requireDefect(actor, 'bug.read', defectId);
  return await listDefectRegressionRounds(defectId);
}
