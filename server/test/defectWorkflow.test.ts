import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFECT_STATUS_FLOW, dueState, isOpenDefect, resolveVerifierId, validateDefectTransition, validateNodeInput } from '../src/modules/defects/index.js';

test('uses the acknowledged workflow with deferred parking and fast close', () => {
  assert.deepEqual(Object.keys(DEFECT_STATUS_FLOW), ['new', 'pending_confirmation', 'acknowledged', 'in_progress', 'deferred', 'resolved', 'pending_verification', 'closed', 'reopened']);
  assert.deepEqual(DEFECT_STATUS_FLOW.new, ['acknowledged', 'closed']);
  assert.deepEqual(DEFECT_STATUS_FLOW.pending_confirmation, ['acknowledged', 'resolved', 'closed']);
  assert.deepEqual(DEFECT_STATUS_FLOW.acknowledged, ['in_progress', 'deferred', 'resolved', 'closed']);
  assert.deepEqual(DEFECT_STATUS_FLOW.in_progress, ['resolved', 'deferred']);
  assert.deepEqual(DEFECT_STATUS_FLOW.deferred, ['in_progress', 'resolved']);
  assert.deepEqual(DEFECT_STATUS_FLOW.resolved, ['pending_verification']);
  assert.deepEqual(DEFECT_STATUS_FLOW.pending_verification, ['closed', 'reopened']);
  assert.deepEqual(DEFECT_STATUS_FLOW.closed, ['reopened']);
});

test('resolved defects require a resolution, verifier and fixed version when versions exist', () => {
  const base = { currentStatus: 'in_progress', nextStatus: 'resolved', hasProjectVersions: true, actorId: 7, verifierId: 8 };
  assert.match(validateDefectTransition(base) || '', /解决结果/);
  assert.match(validateDefectTransition({ ...base, resolutionType: 'fixed' }) || '', /修复版本/);
  assert.equal(validateDefectTransition({ ...base, resolutionType: 'fixed', fixedVersionId: 3 }), null);
});

test('acknowledging assigns an owner and records a conclusion before processing', () => {
  assert.match(validateDefectTransition({ currentStatus: 'new', nextStatus: 'acknowledged', hasProjectVersions: false }) || '', /确认结论/);
  assert.equal(validateDefectTransition({ currentStatus: 'new', nextStatus: 'acknowledged', hasProjectVersions: false, note: '确认是缺陷，指派开发' }), null);
  assert.match(validateDefectTransition({ currentStatus: 'pending_confirmation', nextStatus: 'in_progress', hasProjectVersions: false, note: '跳过确认' }) || '', /不允许/);
  assert.equal(validateDefectTransition({ currentStatus: 'acknowledged', nextStatus: 'in_progress', hasProjectVersions: false, note: '开始修复' }), null);
  const base = { currentStatus: 'pending_confirmation', nextStatus: 'resolved', hasProjectVersions: false, actorId: 1, verifierId: 2, note: '无法修复' };
  assert.equal(validateDefectTransition({ ...base, resolutionType: 'duplicate' }), '标记为重复缺陷时必须关联主缺陷');
  assert.equal(validateDefectTransition({ ...base, resolutionType: 'duplicate', duplicateOfDefectId: 9 }), null);
  assert.equal(validateDefectTransition({ ...base, resolutionType: 'as_designed' }), null);
  assert.equal(validateDefectTransition({ ...base, resolutionType: 'wont_fix' }), null);
});

test('deferring requires a reason and a planned fix date', () => {
  const base = { currentStatus: 'acknowledged', nextStatus: 'deferred', hasProjectVersions: false, note: '下个迭代再修' };
  assert.match(validateDefectTransition({ ...base }) || '', /计划修复日期/);
  assert.match(validateDefectTransition({ ...base, targetFixDate: '2026-10-01', note: '' }) || '', /延期原因/);
  assert.equal(validateDefectTransition({ ...base, targetFixDate: '2026-10-01' }), null);
  assert.equal(validateDefectTransition({ currentStatus: 'in_progress', nextStatus: 'deferred', hasProjectVersions: false, note: '阻塞中', targetFixDate: '2026-10-01' }), null);
  assert.equal(validateDefectTransition({ currentStatus: 'deferred', nextStatus: 'in_progress', hasProjectVersions: false, note: '恢复处理' }), null);
});

test('invalid, duplicate or as-designed defects close directly before fixing starts', () => {
  const base = { hasProjectVersions: false, note: '输入框必填校验缺失判定' };
  assert.match(validateDefectTransition({ ...base, currentStatus: 'new', nextStatus: 'closed' }) || '', /无效缺陷、重复缺陷或设计如此/);
  assert.match(validateDefectTransition({ ...base, currentStatus: 'acknowledged', nextStatus: 'closed', resolutionType: 'cannot_reproduce' }) || '', /无效缺陷、重复缺陷或设计如此/);
  assert.match(validateDefectTransition({ ...base, currentStatus: 'acknowledged', nextStatus: 'closed', resolutionType: 'invalid', note: '' }) || '', /判定依据/);
  assert.equal(validateDefectTransition({ ...base, currentStatus: 'new', nextStatus: 'closed', resolutionType: 'invalid' }), null);
  assert.equal(validateDefectTransition({ ...base, currentStatus: 'acknowledged', nextStatus: 'closed', resolutionType: 'as_designed', note: '产品确认登录超时时长为安全策略' }), null);
  assert.match(validateDefectTransition({ ...base, currentStatus: 'pending_confirmation', nextStatus: 'closed', resolutionType: 'duplicate' }) || '', /主缺陷/);
  assert.equal(validateDefectTransition({ ...base, currentStatus: 'pending_confirmation', nextStatus: 'closed', resolutionType: 'duplicate', duplicateOfDefectId: 5 }), null);
  assert.match(validateDefectTransition({ currentStatus: 'in_progress', nextStatus: 'closed', hasProjectVersions: false }) || '', /不允许/);
  assert.equal(validateNodeInput('closed', { transition_note: '判定依据' }, 'new'), null);
  assert.match(validateNodeInput('closed', { verification_note: '回归通过' }, 'new') || '', /判定依据/);
});

test('only the verifier can close a pending verification defect with evidence', () => {
  const base = { currentStatus: 'pending_verification', nextStatus: 'closed', hasProjectVersions: false, resolverId: 7, verifierId: 8, verificationNote: '回归通过' };
  assert.match(validateDefectTransition({ ...base, actorId: 7 }) || '', /指定验证人/);
  assert.equal(validateDefectTransition({ ...base, actorId: 8 }), null);
});

test('verifier falls back to the reporter when unset', () => {
  // 显式指定的验证人永远优先
  assert.equal(resolveVerifierId(8, 3, 7), 8);
  // 未指定时回落报告人（主路径：测试提缺陷 → 开发修复 → 报告人验证，零指派）
  assert.equal(resolveVerifierId(null, 3, 7), 3);
  assert.equal(resolveVerifierId(null, 3, null), 3);
  // 报告人就是解决者时不可兜底（解决者不能自证），返回 null 让上层给可读错误
  assert.equal(resolveVerifierId(null, 7, 7), null);
  assert.equal(resolveVerifierId(null, null, 7), null);
  // 报告人兜底进关闭校验：验证人缺位的遗留/导入缺陷，报告人可以验证关闭
  const orphanClose = { currentStatus: 'pending_verification', nextStatus: 'closed', hasProjectVersions: false, resolverId: 7, verifierId: null, reporterId: 3, verificationNote: '回归通过' };
  assert.equal(validateDefectTransition({ ...orphanClose, actorId: 3 }), null);
  assert.match(validateDefectTransition({ ...orphanClose, actorId: 9 }) || '', /指定验证人/);
  // 报告人=解决者时兜底失效，任何人关闭都被拒
  assert.match(validateDefectTransition({ ...orphanClose, reporterId: 7, actorId: 7 }) || '', /指定验证人/);
});

test('reopening requires a reason and follows the standard loop', () => {
  assert.match(validateDefectTransition({ currentStatus: 'closed', nextStatus: 'reopened', hasProjectVersions: false }) || '', /重新打开/);
  assert.equal(validateDefectTransition({ currentStatus: 'closed', nextStatus: 'reopened', hasProjectVersions: false, note: '回归失败' }), null);
});

test('open defects include acknowledged and deferred states', () => {
  assert.equal(isOpenDefect('acknowledged'), true);
  assert.equal(isOpenDefect('deferred'), true);
  assert.equal(isOpenDefect('closed'), false);
});

test('due states use the agreed three-day warning window', () => {
  const today = new Date('2026-08-24T10:00:00');
  assert.equal(dueState('2026-08-23', today), 'overdue');
  assert.equal(dueState('2026-08-27', today), 'due_soon');
  assert.equal(dueState('2026-08-28', today), 'on_track');
});
