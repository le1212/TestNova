/**
 * 用例生成模板单测：settings 读写 roundtrip、载荷校验、激活/删除/默认语义、
 * create 冻结进 scope（含 template_id 解析）、prompt_version 含模板指纹。
 * 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-gen-template-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const {
  activateTemplate, deleteTemplate, getCaseGenerationTemplateConfig, resolveActiveTemplate,
  saveTemplate, templateFingerprint, validateTemplatePayload,
} = await import('../src/modules/cases/public.js');
const { createCaseGenerationTask } = await import('../src/modules/tasks/index.js');
const { seedRbac } = await import('../src/rbac.js');

seedRbac(db);
const adminId = Number(db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get()!.id);
const projectRow = db.prepare(`INSERT INTO projects(name, code) VALUES ('模板测试项目', 'TPL-TEST')`).run() as any;
const projectId = Number(projectRow.lastInsertRowid);

test('validateTemplatePayload：名称/长度/方法白名单校验', async () => {
  assert.ok(validateTemplatePayload({ name: '' }).error);
  assert.ok(validateTemplatePayload({ name: 'x'.repeat(61) }).error);
  assert.ok(validateTemplatePayload({ name: '长正文', system_template: 'x'.repeat(8001) }).error);
  assert.ok(validateTemplatePayload({ name: '坏方法', design_methods: ['拍脑袋'] }).error);
  const ok = validateTemplatePayload({ name: '正常', system_template: '规则', design_methods: ['等价类', '边界值', '等价类'] });
  assert.equal(ok.error, undefined);
  if (!('error' in ok)) assert.deepEqual(ok.design_methods, ['等价类', '边界值'], '去重失败');
});

test('save/activate/delete roundtrip + 默认语义', async () => {
  const saved = saveTemplate({ name: '模板A', system_template: '规则A', design_methods: ['等价类'] }) as any;
  assert.ok(!saved.error, saved.error);
  assert.equal(saved.active_id, saved.templates[0].id, '首个模板自动设为默认');
  const saved2 = saveTemplate({ name: '模板B', system_template: '', design_methods: [] }) as any;
  assert.equal(saved2.templates.length, 2);
  // activate 切换默认
  const activated = activateTemplate(saved2.templates[1].id) as any;
  assert.equal(activated.active_id, saved2.templates[1].id);
  // resolveActive：指定 id 优先于激活；指定不存在的回落激活
  const resolved = resolveActiveTemplate(saved.templates[0].id);
  assert.equal(resolved?.name, '模板A');
  const fallback = resolveActiveTemplate('nonexistent');
  assert.equal(fallback?.name, '模板B');
  // 删除默认模板 → 默认顺延首个
  const deleted = deleteTemplate(saved2.templates[1].id) as any;
  assert.equal(deleted.active_id, saved.templates[0].id);
  assert.ok(deleteTemplate('nonexistent').error);
});

test('create 冻结：template_id → scope.options.template + prompt_version 含指纹', async () => {
  const saved = saveTemplate({ name: '冻结模板', system_template: '冻结规则正文', design_methods: ['边界值'] }) as any;
  // saveTemplate 追加到既有清单（roundtrip 测试已建「模板A」），冻结目标取本次新增的最后一项
  const template = saved.templates[saved.templates.length - 1];
  const row = await createCaseGenerationTask(projectId, adminId, {
    origin: 'ai_panel',
    requirement_id: null,
    points: [{ point: '冻结测试点', category: '功能' }],
    options: { template_id: template.id },
  }, 'tpl-freeze-key-1') as any;
  assert.ok(row.id > 0);
  const scope = JSON.parse(row.scope_json);
  assert.equal(scope.options.template?.system_template, '冻结规则正文', '模板未冻结进 scope');
  assert.deepEqual(scope.options.template.design_methods, ['边界值']);
  assert.ok(String(row.prompt_version).includes('.tpl.'), 'prompt_version 未拼模板指纹');
  assert.ok(String(row.prompt_version).includes(templateFingerprint({ system_template: '冻结规则正文', design_methods: ['边界值'], id: '', name: '', updated_at: '' })), '指纹值不匹配');
  // 未指定 template_id 时走「激活默认」语义：settings 里有激活模板 → 仍拼指纹；
  // 要测纯版本号场景需先清空全部模板与激活态
  const row2 = await createCaseGenerationTask(projectId, adminId, {
    origin: 'ai_panel',
    requirement_id: null,
    points: [{ point: '无模板点', category: '功能' }],
    options: {},
  }, 'tpl-freeze-key-2') as any;
  const cfgNow = getCaseGenerationTemplateConfig();
  if (cfgNow.active_id) {
    assert.ok(String(row2.prompt_version).includes('.tpl.'), '有激活模板时应拼指纹');
  } else {
    assert.ok(!String(row2.prompt_version).includes('.tpl.'), '无模板不应拼指纹');
  }
  // 幂等：同 request_key 回查同一任务
  const row3 = await createCaseGenerationTask(projectId, adminId, {
    origin: 'ai_panel',
    requirement_id: null,
    points: [{ point: '冻结测试点', category: '功能' }],
    options: {},
  }, 'tpl-freeze-key-1') as any;
  assert.equal(row3.id, row.id, '幂等键失效');
});
