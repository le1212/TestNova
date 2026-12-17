import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-prototype-tools-'));
process.chdir(workDir);

const { getPrototypeTools } = await import('../src/ai/prototypeTools.js');
const { db, setSetting } = await import('../src/db.js');

function setupFixture() {
  const projectId = Number(db.prepare(`INSERT INTO projects (name) VALUES ('原型工具测试项目')`).run().lastInsertRowid);
  const otherProjectId = Number(db.prepare(`INSERT INTO projects (name) VALUES ('其他项目')`).run().lastInsertRowid);
  const requirementId = Number(db.prepare(`INSERT INTO requirements (project_id, name, raw_content) VALUES (?, '登录需求', '## 登录\n输入手机号和密码后点击登录。')`).run(projectId).lastInsertRowid);
  const prototypeId = Number(db.prepare(
    `INSERT INTO prototypes (project_id, name, source_type, storage_path, version_label) VALUES (?, '阳合原型', 'xdpacks', 'fixture-proto', 'v1')`
  ).run(projectId).lastInsertRowid);
  const boardId = Number(db.prepare(
    `INSERT INTO prototype_boards (prototype_id, name, width, height, image_path, sort_order) VALUES (?, '登录页', 375, 812, 'login.png', 1)`
  ).run(prototypeId).lastInsertRowid);
  db.prepare(
    `INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title)
     VALUES (?, ?, ?, '登录页', 's-1', '登录')`
  ).run(requirementId, prototypeId, boardId);
  return { projectId, otherProjectId, requirementId, prototypeId, boardId };
}

test('原型 Agent 工具：清单与详情按项目收口，并返回画板/章节绑定', async () => {
  const fixture = setupFixture();
  const tools = getPrototypeTools();
  assert.deepEqual(tools.map((tool) => tool.name), [
    'list_prototypes', 'get_prototype', 'analyze_prototype_boards', 'extract_prototype_test_points', 'walk_prototype_consistency',
  ]);
  assert.ok(tools.every((tool) => tool.isReadOnly?.({}) === true));

  const list = tools.find((tool) => tool.name === 'list_prototypes')!;
  const listed = await list.call({}, { projectId: fixture.projectId });
  assert.equal(listed.success, true);
  const listData = listed.data as any;
  assert.equal(listData.原型数量, 1);
  assert.equal(listData.原型[0].原型ID, fixture.prototypeId);
  assert.equal(listData.原型[0].画板数, 1);
  assert.equal(listData.原型[0].章节绑定数, 1);

  const otherListed = await list.call({}, { projectId: fixture.otherProjectId });
  assert.equal((otherListed.data as any).原型数量, 0);

  const get = tools.find((tool) => tool.name === 'get_prototype')!;
  const detail = await get.call({ 原型ID: fixture.prototypeId }, { projectId: fixture.projectId });
  assert.equal(detail.success, true);
  const detailData = detail.data as any;
  assert.equal(detailData.画板.length, 1);
  assert.equal(detailData.画板[0].所属章节, '登录');
  assert.equal(detailData.章节绑定[0].需求文档ID, fixture.requirementId);

  const crossProject = await get.call({ 原型ID: fixture.prototypeId }, { projectId: fixture.otherProjectId });
  assert.equal(crossProject.success, false);
  assert.match(crossProject.error || '', /不属于当前项目/);
});

test('原型 Agent 工具：识别/提取/走查遵守视觉开关与画板归属校验，不静默降级', async () => {
  const fixture = setupFixture();
  const tools = getPrototypeTools();
  const analyze = tools.find((tool) => tool.name === 'analyze_prototype_boards')!;
  const extract = tools.find((tool) => tool.name === 'extract_prototype_test_points')!;
  const walk = tools.find((tool) => tool.name === 'walk_prototype_consistency')!;

  setSetting('ai.vision_enabled', '0');
  const disabled = await analyze.call({ 原型ID: fixture.prototypeId }, { projectId: fixture.projectId });
  assert.equal(disabled.success, false);
  assert.match(disabled.error || '', /图片理解/);

  setSetting('ai.vision_enabled', '1');
  const invalidBoards = await analyze.call({ 原型ID: fixture.prototypeId, 画板ID: ['bad'] }, { projectId: fixture.projectId });
  assert.equal(invalidBoards.success, false);
  assert.match(invalidBoards.error || '', /正整数数组/);

  const foreignBoards = await analyze.call({ 原型ID: fixture.prototypeId, 画板ID: [fixture.boardId + 999] }, { projectId: fixture.projectId });
  assert.equal(foreignBoards.success, false);
  assert.match(foreignBoards.error || '', /不属于该原型/);

  // 夹具没有真实图片：视觉服务前置校验通过后，应在取图阶段失败，不能返回“画板为空”或调用模型
  const noImage = await analyze.call({ 原型ID: fixture.prototypeId }, { projectId: fixture.projectId });
  assert.equal(noImage.success, false);
  assert.match(noImage.error || '', /图片均不可读取/);

  const extractNoImage = await extract.call({ 原型ID: fixture.prototypeId, 需求ID: fixture.requirementId }, { projectId: fixture.projectId });
  assert.equal(extractNoImage.success, false);
  assert.match(extractNoImage.error || '', /图片均不可读取/);

  const walkNoImage = await walk.call({ 原型ID: fixture.prototypeId, 需求ID: fixture.requirementId }, { projectId: fixture.projectId });
  assert.equal(walkNoImage.success, false);
  assert.match(walkNoImage.error || '', /图片均不可读取/);
});

test('原型 Agent 工具：一致性走查要求需求已绑定该原型画板', async () => {
  const fixture = setupFixture();
  const otherRequirementId = Number(db.prepare(`INSERT INTO requirements (project_id, name) VALUES (?, '未绑定需求')`).run(fixture.projectId).lastInsertRowid);
  const walk = getPrototypeTools().find((tool) => tool.name === 'walk_prototype_consistency')!;
  const unbound = await walk.call({ 原型ID: fixture.prototypeId, 需求ID: otherRequirementId }, { projectId: fixture.projectId });
  assert.equal(unbound.success, false);
  assert.match(unbound.error || '', /没有绑定/);
  assert.equal(fixture.requirementId > 0, true);
});
