/**
 * 外发消息模板单测（三期）：校验白名单、占位符替换、按类型命中、回退默认、启用开关。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-notif-tpl-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

await import('../src/db/index.js');
const {
  applyNotificationTemplate, getNotificationTemplates, saveNotificationTemplates,
  validateTemplate, validateTemplatesPayload,
} = await import('../src/modules/notifications/public.js');
const { setSetting } = await import('../src/db.js');
const { NOTIFICATION_TEMPLATES_KEY } = await import('../src/modules/notifications/public.js');

test('校验：占位符白名单外拒绝、类型枚举校验、空模板拒绝', () => {
  assert.ok(validateTemplate({ name: 'T', type: 'status_changed', title_template: '{{project}} {{title}}', content_template: '{{content}}' }).normalized);
  assert.ok(validateTemplate({ name: 'T', type: 'status_changed', title_template: '{{bad_var}}' }).error?.includes('不支持的占位符'));
  assert.ok(validateTemplate({ name: 'T', type: 'not_a_type', title_template: 'x' }).error?.includes('通知类型无效'));
  assert.ok(validateTemplate({ name: 'T', type: 'status_changed', title_template: '', content_template: '' }).error?.includes('至少填一个'));
  assert.ok(validateTemplate({ name: '', type: 'status_changed', title_template: 'x' }).error?.includes('名称必填'));
  // 重复 type 整包拒绝
  assert.ok(validateTemplatesPayload({ templates: [
    { name: 'A', type: 'status_changed', title_template: 'x' },
    { name: 'B', type: 'status_changed', title_template: 'y' },
  ] }).error?.includes('重复'));

});

test('渲染：命中启用模板按占位符替换，未命中/停用/损坏配置回落 null（默认拼接）', () => {
  saveNotificationTemplates({ templates: [
    { id: 'tpl-1', name: '缺陷解决', type: 'status_changed', title_template: '【{{project}}】{{title}} 已更新', content_template: '{{content}}\n详情：{{link}}', enabled: true },
    { id: 'tpl-2', name: '停用的', type: 'assignment', title_template: '不该命中', content_template: '', enabled: false },
  ] });
  const hit = applyNotificationTemplate('status_changed', {
    project: '星测商城', type: 'status_changed', title: '登录失败', content: '已修复', link: 'http://s/defects/1',
  });
  assert.deepEqual(hit, { title: '【星测商城】登录失败 已更新', content: '已修复\n详情：http://s/defects/1' });
  // 停用模板不命中
  assert.equal(applyNotificationTemplate('assignment', { project: 'p', type: 'assignment', title: 't', content: 'c', link: '' }), null);
  // 无模板类型回落 null
  assert.equal(applyNotificationTemplate('comment', { project: 'p', type: 'comment', title: 't', content: 'c', link: '' }), null);
  // 标题留空 → 用默认标题（content 只用模板）
  saveNotificationTemplates({ templates: [{ id: 'tpl-3', name: '仅正文', type: 'comment', title_template: '', content_template: '前缀：{{content}}', enabled: true }] });
  const partial = applyNotificationTemplate('comment', { project: '', type: 'comment', title: '默认标题保留', content: '正文', link: '' });
  assert.equal(partial!.title, '默认标题保留');
  assert.equal(partial!.content, '前缀：正文');
});

test('损坏配置回落空模板（不抛错）', () => {
  setSetting(NOTIFICATION_TEMPLATES_KEY, '{broken json');
  assert.deepEqual(getNotificationTemplates().templates, []);
  assert.equal(applyNotificationTemplate('status_changed', { project: '', type: 'status_changed', title: 't', content: 'c', link: '' }), null);
});
