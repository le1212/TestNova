/**
 * 缺陷生命周期三项增强单测（迁移 126）：
 * - 回归联动：解决态通知关联用例最近执行人、发起回归轮次（scope_source + 溯源列 + 活动流）
 * - 自定义字段：净化白名单（键名/类型/上限）、创建透传、详情读模型
 * - 禅道映射：severity/priority/resolution/status 双向映射口径
 * - 关联类型：blocks 关系写入与门禁计数联动
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-defect-lifecycle-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { seedRbac } = await import('../src/rbac.js');
const { createDefect, getDefectNeighbors, transitionDefect } = await import('../src/modules/defects/index.js');
const { createDefectRegressionRound, listDefectRegressionRounds, regressionEligibleCases } = await import('../src/modules/defects/index.js');
const { mapZentaoBug, RESOLUTION_MAP } = await import('../src/modules/defects/index.js');

seedRbac(db);
const admin = { id: 1, username: 'admin', display_name: '管理员', role: 'admin', session_version: 1 } as any;
const executorUser = Number(db.prepare(`INSERT INTO users(username, password_hash, display_name, role, status) VALUES ('exec1', 'x', '执行员甲', 'member', 'active')`).run().lastInsertRowid);
const projectId = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('缺陷生命周期项目', 'DLC')`).run().lastInsertRowid);

async function makeDefect(title: string, extra: Record<string, unknown> = {}): Promise<number> {
  const detail = await createDefect({ project_id: projectId, title, assignee_user_id: executorUser, ...extra } as any, admin);
  return Number(detail.id);
}

test('回归联动：发起回归轮次写 scope_source/regression_of_defect_id 且活动流留痕', async () => {
  const caseId = Number(db.prepare(`INSERT INTO cases(project_id, title, steps, status) VALUES (?, '回归用例A', '[]', 'active')`).run(projectId).lastInsertRowid);
  const defectId = await makeDefect('登录失败缺陷');
  db.prepare(`INSERT INTO defect_cases (defect_id, case_id, relation_type) VALUES (?, ?, 'found_by')`).run(defectId, caseId);
  const versionId = Number(db.prepare(`INSERT INTO versions(project_id, name) VALUES (?, 'V1')`).run(projectId).lastInsertRowid);
  const result = await createDefectRegressionRound({ defectId, projectId, userId: admin.id, userName: admin.display_name });
  assert.ok(result.round_id > 0);
  assert.equal(result.case_count, 1);
  const round = db.prepare(`SELECT scope_source, regression_of_defect_id, phase_type FROM rounds WHERE id = ?`).get(result.round_id) as any;
  assert.equal(round.scope_source, 'regression');
  assert.equal(round.regression_of_defect_id, defectId);
  assert.equal(round.phase_type, 'regression');
  const event = db.prepare(`SELECT action, after_json FROM defect_events WHERE defect_id = ? AND action = 'regression_started'`).get(defectId) as any;
  assert.ok(event, '回归发起必须写活动流');
  assert.equal(JSON.parse(event.after_json).round_id, result.round_id);
  const rounds = await listDefectRegressionRounds(defectId);
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].case_count, 1);
  // 无效用例过滤：已删用例不进回归
  db.prepare(`UPDATE cases SET deleted_at = datetime('now','localtime') WHERE id = ?`).run(caseId);
  assert.equal((await regressionEligibleCases(defectId)).length, 0);
  void versionId;
});

test('回归联动：解决态通知关联用例最近执行人（文本 executor 反查）', async () => {
  const { notifyRegressionRelatedUsers } = await import('../src/modules/defects/index.js');
  const caseId = Number(db.prepare(`INSERT INTO cases(project_id, title, steps, status) VALUES (?, '通知用例B', '[]', 'active')`).run(projectId).lastInsertRowid);
  const defectId = await makeDefect('通知缺陷C');
  db.prepare(`INSERT INTO defect_cases (defect_id, case_id) VALUES (?, ?)`).run(defectId, caseId);
  const versionId = Number(db.prepare(`INSERT INTO versions(project_id, name) VALUES (?, 'V2')`).run(projectId).lastInsertRowid);
  const roundId = Number(db.prepare(`INSERT INTO rounds(version_id, name, created_by) VALUES (?, '通知轮次', 'admin')`).run(versionId).lastInsertRowid);
  // 轮内执行记录：executor 用文本「执行员甲」反查 executorUser
  db.prepare(`INSERT INTO exec_records (case_id, version_id, round_id, executor, result) VALUES (?, ?, ?, '执行员甲', 'failed')`).run(caseId, versionId, roundId);
  const notified = await notifyRegressionRelatedUsers(defectId, projectId, admin.id, '通知缺陷C', 'resolved');
  assert.equal(notified, 1, '执行员甲应收到一条通知');
  const notification = db.prepare(`SELECT user_id, type, defect_id FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1`).get(executorUser) as any;
  assert.equal(notification.type, 'status_changed');
  assert.equal(notification.defect_id, defectId);
  // 操作者本人执行过关联用例时不自扰：换一个只由 admin 执行的用例
  const defectId2 = await makeDefect('自扰缺陷D');
  db.prepare(`INSERT INTO defect_cases (defect_id, case_id) VALUES (?, ?)`).run(defectId2, caseId);
  db.prepare(`INSERT INTO exec_records (case_id, version_id, round_id, executor, result) VALUES (?, ?, ?, '管理员', 'failed')`).run(caseId, versionId, roundId);
  assert.equal(await notifyRegressionRelatedUsers(defectId2, projectId, admin.id, '自扰缺陷D', 'resolved'), 0);
});

test('自定义字段：净化白名单 + 创建透传 + 详情读模型', async () => {
  const detail = await createDefect({
    project_id: projectId,
    title: '自定义字段缺陷E',
    custom_fields: {
      env_label: '预发',          // 合法 text
      retry_count: 3,             // 合法 number
      is_regressed: true,         // 合法 boolean
      tags_list: ['回归', '核心'], // 合法 string[]
      'Bad Key': '非法键名',       // 键名不合法 → 丢弃
      overflow: 'x'.repeat(3000), // 超长 → 截断到 2000
      empty: '',                  // 空串 → 丢弃
    },
  } as any, admin);
  const stored = db.prepare(`SELECT custom_fields FROM defects WHERE id = ?`).get(detail.id) as any;
  const fields = JSON.parse(stored.custom_fields);
  assert.equal(fields.env_label, '预发');
  assert.equal(fields.retry_count, 3);
  assert.equal(fields.is_regressed, true);
  assert.deepEqual(fields.tags_list, ['回归', '核心']);
  assert.ok(!('Bad Key' in fields), '非法键名必须被丢弃');
  assert.ok(!('empty' in fields), '空值必须被丢弃');
  assert.equal(String(fields.overflow).length, 2000, '超长值截断到 2000');
  // 详情读模型吐出解析后的对象
  assert.equal(detail.custom_fields.env_label, '预发');
  // 流转更新透传（new 的合法下一跳是 acknowledged，需带节点负责人）
  const updated = await transitionDefect(detail.id, { status: 'acknowledged', assignee_user_id: executorUser, transition_note: '确认缺陷', custom_fields: { env_label: '生产' } } as any, admin);
  assert.equal(updated.custom_fields.env_label, '生产');
});

test('禅道映射：severity/priority/resolution/status 口径', async () => {
  const mapped = mapZentaoBug({ id: 42, title: '禅道缺陷', severity: '1', pri: '2', status: 'closed', resolution: 'fixed', steps: '步骤描述' });
  assert.equal(mapped.external_no, 'ZENTAO-42');
  assert.equal(mapped.severity, 'critical');
  assert.equal(mapped.priority, 'P1');
  assert.equal(mapped.status, 'closed');
  assert.equal(mapped.resolution_type, 'fixed');
  const active = mapZentaoBug({ id: 43, title: '活跃缺陷', status: 'active', severity: '3', pri: '3' });
  assert.equal(active.status, 'in_progress');
  assert.equal(active.resolution_type, null);
  // 映射表完整性：可外发的 resolution_type 都能落到禅道值（invalid 是本项目快速关闭专用判定，
  // 禅道侧无对应 resolution，关闭语义由禅道自身 closed 状态表达，不在外发映射内）
  for (const ours of ['fixed', 'duplicate', 'external_cause', 'cannot_reproduce', 'as_designed', 'postponed', 'wont_fix']) {
    assert.ok(Object.values(RESOLUTION_MAP).includes(ours), `RESOLUTION_MAP 缺少 ${ours}`);
  }
});

test('关联类型：blocks 写入与发布门禁计数联动', async () => {
  const { OPEN_DEFECT_STATUSES } = await import('../src/defectStatuses.js');
  const blockerId = await makeDefect('阻塞缺陷F');
  const blockedId = await makeDefect('被阻塞缺陷G');
  const caseId = Number(db.prepare(`INSERT INTO cases(project_id, title, steps, status) VALUES (?, '关联用例H', '[]', 'active')`).run(projectId).lastInsertRowid);
  db.prepare(`INSERT INTO defect_cases (defect_id, case_id, relation_type) VALUES (?, ?, 'blocks')`).run(blockerId, caseId);
  db.prepare(`INSERT INTO defect_cases (defect_id, case_id, relation_type) VALUES (?, ?, 'relates')`).run(blockedId, caseId);
  const blockedCount = Number((db.prepare(`
    SELECT COUNT(DISTINCT dc.defect_id) AS n
    FROM defect_cases dc
    JOIN defect_cases dc2 ON dc2.case_id = dc.case_id AND dc2.defect_id != dc.defect_id AND dc2.relation_type = 'blocks'
    JOIN defects blocker ON blocker.id = dc2.defect_id AND blocker.deleted_at IS NULL AND blocker.status IN (${OPEN_DEFECT_STATUSES.map((s) => `'${s}'`).join(',')})
    JOIN defects blocked ON blocked.id = dc.defect_id AND blocked.deleted_at IS NULL AND blocked.status IN (${OPEN_DEFECT_STATUSES.map((s) => `'${s}'`).join(',')})
    WHERE dc.relation_type IN ('blocks','found_by','relates','duplicates') AND blocked.project_id = ?
  `).get(projectId) as any).n);
  assert.equal(blockedCount, 1, '被阻塞缺陷G 应计入门禁');
  // 阻塞者关闭后门禁清零
  await transitionDefect(blockerId, { status: 'closed', resolution_type: 'invalid', transition_note: '无效判定', verification_note: '确认无效' } as any, admin);
  const afterClose = Number((db.prepare(`
    SELECT COUNT(DISTINCT dc.defect_id) AS n
    FROM defect_cases dc
    JOIN defect_cases dc2 ON dc2.case_id = dc.case_id AND dc2.defect_id != dc.defect_id AND dc2.relation_type = 'blocks'
    JOIN defects blocker ON blocker.id = dc2.defect_id AND blocker.deleted_at IS NULL AND blocker.status IN (${OPEN_DEFECT_STATUSES.map((s) => `'${s}'`).join(',')})
    JOIN defects blocked ON blocked.id = dc.defect_id AND blocked.deleted_at IS NULL AND blocked.status IN (${OPEN_DEFECT_STATUSES.map((s) => `'${s}'`).join(',')})
    WHERE dc.relation_type IN ('blocks','found_by','relates','duplicates') AND blocked.project_id = ?
  `).get(projectId) as any).n);
  assert.equal(afterClose, 0, '阻塞者关闭后门禁计数应清零');
});

test('队列相邻缺陷：与队列默认排序一致，不跨项目、跳过已删除', async () => {
  const navProject = Number(db.prepare(`INSERT INTO projects(name, code) VALUES ('导航项目', 'NAV')`).run().lastInsertRowid);
  const first = Number((await createDefect({ project_id: navProject, title: '导航A' } as any, admin)).id);
  const second = Number((await createDefect({ project_id: navProject, title: '导航B' } as any, admin)).id);
  const third = Number((await createDefect({ project_id: navProject, title: '导航C' } as any, admin)).id);
  const middle = await getDefectNeighbors(admin, second);
  // 三条同状态/优先级/日期，默认排序在 tiebreaker 上按 id 倒序：上一条=更新的缺陷，下一条=更早的缺陷
  assert.equal(middle.prev?.id, third);
  assert.equal(middle.next?.id, first);
  assert.equal((await getDefectNeighbors(admin, third)).prev, null);
  assert.equal((await getDefectNeighbors(admin, first)).next, null);
  // 已删除的相邻缺陷不参与导航
  db.prepare(`UPDATE defects SET deleted_at = datetime('now','localtime') WHERE id = ?`).run(first);
  assert.equal((await getDefectNeighbors(admin, second)).next, null);
});
