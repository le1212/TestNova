/**
 * 禅道缺陷双向同步编排（P2，对标 MeterSphere「手动同步缺陷」）：
 * - pull：拉禅道 Bug → 按 external_no（ZENTAO-{id}) upsert 本项目 defects；
 *   本地已有同标题缺陷不重复建（title 精确命中跳过，防双份）。
 * - push：本项目缺陷（未带 external_no）→ 禅道 create；结果写回 external_no，
 *   已带 external_no 的缺陷不重推（单向快照对齐由 pull 覆盖）。
 * - 状态机不越界：pull 侧 status 映射后 closed 直接落 closed（免验证链，禅道已闭环），
 *   其余统一 in_progress 由人工在系统内确认；push 侧只外发 resolved（禅道 resolve）。
 * 同步是手动触发（对标 MS 手动同步按钮）；每项目单连接（UNIQUE(project_id)）。
 * SQL 与行映射在 modules/defects/repositories/zentao.ts；本文件只做同步编排与审计。
 */
import { now } from '../../../db.js';
import * as defectsRepo from '../repositories/index.js';
import * as zentaoRepo from '../repositories/zentao.js';
import { logAudit } from '../../platform/public.js';
import { defectNoFromPrefix, projectCodePrefix } from '../domain/fields.js';
import {
  fetchZentaoBugs, mapZentaoBug, pushZentaoBug, pushZentaoResolve,
  type ZentaoConnection,
} from './zentao.js';

export interface SyncResult {
  pulled: number;
  created: number;
  updated: number;
  pushed: number;
  skipped: number;
  error: string | null;
}

/** 拉取同步：禅道 → 本项目。同标题已存在（本项目缺陷）跳过；external_no 命中则更新。 */
export async function syncFromZentao(projectId: number, options: { full?: boolean } = {}): Promise<SyncResult> {
  const connection = await zentaoRepo.findEnabledZentaoConnection(projectId);
  if (!connection) throw new Error('当前项目未配置禅道连接或已停用');
  const result: SyncResult = { pulled: 0, created: 0, updated: 0, pushed: 0, skipped: 0, error: null };
  try {
    const bugs = await fetchZentaoBugs(connection as ZentaoConnection, { full: options.full });
    result.pulled = bugs.length;
    const projectCode = await defectsRepo.findProjectCode(projectId);
    for (const bug of bugs) {
      const mapped = mapZentaoBug(bug);
      const externalNo = mapped.external_no;
      const existing = await zentaoRepo.findZentaoDefectByExternalNo(projectId, externalNo);
      if (existing) {
        // 全部同步字段一致才跳过：禅道侧仅改 severity/priority/resolution（标题状态不变）也要落地
        const sameSeverity = existing.severity === mapped.severity;
        const samePriority = existing.priority === mapped.priority;
        const sameResolution = (existing.resolution_type || null) === (mapped.resolution_type || null);
        if (existing.title === mapped.title && existing.status === mapped.status && sameSeverity && samePriority && sameResolution) { result.skipped += 1; continue; }
        // resolution_type 直接覆盖（不 COALESCE）：禅道侧重开会清 resolution，本地应忠实镜像该事实；
        // 若用 COALESCE 防误清，重开场景比对恒不等，每次 pull 都重复 UPDATE 虚增计数
        await zentaoRepo.updateZentaoPulledDefect({
          id: existing.id,
          title: mapped.title,
          status: mapped.status,
          resolutionType: mapped.resolution_type,
          severity: mapped.severity,
          priority: mapped.priority,
          updatedAt: now(),
        });
        result.updated += 1;
        continue;
      }
      // 同标题跳过：本项目已有同名缺陷（如历史文件导入）时不重复建，避免双份
      const duplicate = await zentaoRepo.findZentaoDefectByTitle(projectId, mapped.title);
      if (duplicate) { result.skipped += 1; continue; }
      const at = now();
      const id = await zentaoRepo.insertZentaoDefect({
        projectId,
        defectNo: `TEMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        externalNo,
        title: mapped.title,
        description: mapped.description,
        severity: mapped.severity,
        priority: mapped.priority,
        status: mapped.status,
        createdAt: at,
        updatedAt: at,
      });
      await defectsRepo.setDefectNumber(id, defectNoFromPrefix(projectCodePrefix(projectCode || undefined, projectId), id));
      result.created += 1;
    }
    const syncedAt = now();
    await zentaoRepo.markZentaoConnectionSync({ id: connection.id, syncedAt, status: 'ok', error: null, updatedAt: syncedAt });
    logAudit('system', 'zentao_sync_pull', `project:${projectId}`, `拉取 ${result.pulled}，新建 ${result.created}，更新 ${result.updated}，跳过 ${result.skipped}`);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    result.error = message;
    const syncedAt = now();
    await zentaoRepo.markZentaoConnectionSync({ id: connection.id, syncedAt, status: 'error', error: message.slice(0, 500), updatedAt: syncedAt });
  }
  return result;
}

/** 推送同步：本项目缺陷 → 禅道。只推未带 external_no 的未关闭缺陷；解决态顺带外发 resolve。 */
export async function syncToZentao(projectId: number, defectId?: number): Promise<SyncResult> {
  const connection = await zentaoRepo.findEnabledZentaoConnection(projectId);
  if (!connection) throw new Error('当前项目未配置禅道连接或已停用');
  const result: SyncResult = { pulled: 0, created: 0, updated: 0, pushed: 0, skipped: 0, error: null };
  try {
    const rows = await zentaoRepo.listZentaoPushCandidates(projectId, defectId);
    for (const defect of rows) {
      if (defect.status === 'closed') { result.skipped += 1; continue; }
      try {
        const bugId = await pushZentaoBug(connection as ZentaoConnection, {
          title: defect.title,
          description: defect.description || '',
          severity: defect.severity,
          priority: defect.priority,
        });
        if (bugId) {
          await zentaoRepo.setZentaoDefectExternalNo(defect.id, `ZENTAO-${bugId}`, now());
          // 已解决的缺陷推完创建后立刻补 resolve，避免禅道侧停在 active
          if (['resolved', 'pending_verification'].includes(String(defect.status)) && defect.resolution_type) {
            await pushZentaoResolve(connection as ZentaoConnection, bugId, String(defect.resolution_type), '由测试管理系统同步');
          }
          result.pushed += 1;
        } else {
          // 禅道部分版本成功页不带 Bug ID：无法回写 external_no，再推会重复建——防重复跳过并明示
          result.skipped += 1;
          if (!result.error) result.error = '禅道未返回 Bug 编号，无法回写关联（该缺陷已跳过以防重复推送），请检查禅道版本接口返回格式';
        }
      } catch (pushError: unknown) {
        result.skipped += 1;
        if (!result.error) result.error = pushError instanceof Error ? pushError.message : String(pushError);
      }
    }
    const syncedAt = now();
    await zentaoRepo.markZentaoConnectionSync({
      id: connection.id,
      syncedAt,
      status: result.error ? 'partial' : 'ok',
      error: result.error ? result.error.slice(0, 500) : null,
      updatedAt: syncedAt,
    });
    logAudit('system', 'zentao_sync_push', `project:${projectId}`, `外发 ${result.pushed}，跳过 ${result.skipped}`);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    result.error = message;
    // 推送整体失败不刷新 last_synced_at（与旧实现一致）
    await zentaoRepo.markZentaoConnectionSync({ id: connection.id, syncedAt: null, status: 'error', error: message.slice(0, 500), updatedAt: now() });
  }
  return result;
}
