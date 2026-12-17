/**
 * 原型草稿「去重 + 更新落库」端到端测试（真实 HTTP + 临时库）：
 * - plan 预检把已有章节匹配为「更新」、内容未变标为跳过、其余新增；
 * - confirm 只替换目标章节正文并保留下级小节，新增章节追加到文末；
 * - 更新正文诱发 outline 插入标题时，章节序号顺延并重映射画板绑定与批注；
 * - 需求点按标题同步（保留用例关联），未匹配的新章节补建需求点；
 * - 新增章节与已有标题归一化重名时返回 409 结构化冲突；
 * - 并发改动目标章节时返回 target_section_changed，拒绝写入错章。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jwt from 'jsonwebtoken';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-proto-confirm-'));
process.chdir(workDir);

const { db } = await import('../src/db/index.js');
const { prototypesRouter } = await import('../src/modules/prototypes/routes.js');
const { requirementsRouter } = await import('../src/modules/requirements/routes.js');

const admin = db.prepare(`SELECT id, session_version FROM users WHERE username = 'admin'`).get() as { id: number; session_version: number } | undefined;
const project = db.prepare(`SELECT id FROM projects ORDER BY id LIMIT 1`).get() as { id: number } | undefined;
assert.ok(admin && project, '种子数据必须包含 admin 与示例项目');
const testEndpoint = db.prepare(`SELECT id FROM project_endpoints WHERE project_id = ? AND enabled = 1 ORDER BY sort, id LIMIT 1`).get(project!.id) as { id: number } | undefined;
assert.ok(testEndpoint, '种子项目必须配置至少一个适用端（草稿落库要求原型有端归属）');

const token = jwt.sign(
  { id: admin.id, username: 'admin', display_name: '管理员', role: 'admin', session_version: admin.session_version || 1 },
  process.env.JWT_SECRET || 'tcm-local-secret'
);

const { startTestServer } = await import('./helpers/testServer.js');
const { baseUrl, close } = await startTestServer([prototypesRouter, requirementsRouter], { jsonLimit: '5mb' });
const apiBase = `${baseUrl}/api`;
const base = `${apiBase}/prototypes`;

after(close);

function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

test('原型草稿去重与更新落库：匹配更新、保留小节、顺延重映射、需求点同步、冲突守卫', async () => {
  /* ---------- 夹具：文档（含下级小节）+ 两个需求点 + 原型画板绑定 + 一条批注 ---------- */
  const raw = [
    '## 登录页',
    '',
    '旧登录正文：手机号、验证码、登录按钮。',
    '',
    '### 登录-校验态',
    '',
    '校验正文',
    '',
    '## 订单列表',
    '',
    '旧订单正文。',
  ].join('\n');
  const docId = Number(db.prepare(
    `INSERT INTO requirements (project_id, name, version, description, created_by, endpoint_id, raw_content) VALUES (?, '灵犀百货-小程序 需求', '', '', '管理员', ?, ?)`
  ).run(project!.id, testEndpoint!.id, raw).lastInsertRowid);
  const insertPoint = db.prepare(`INSERT INTO requirement_points (requirement_id, title, description, priority, status, sort) VALUES (?, ?, ?, 'P2', 'open', ?)`);
  insertPoint.run(docId, '登录页', '旧登录描述', 1);
  insertPoint.run(docId, '订单列表', '旧订单描述', 2);

  const prototypeId = Number(db.prepare(
    `INSERT INTO prototypes (project_id, name, source_type) VALUES (?, '灵犀百货-小程序', 'images')`
  ).run(project!.id).lastInsertRowid);
  db.prepare(`UPDATE prototypes SET endpoint_id = ? WHERE id = ?`).run(testEndpoint!.id, prototypeId);
  const insertBoard = db.prepare(`INSERT INTO prototype_boards (prototype_id, name, image_path) VALUES (?, ?, '')`);
  const loginBoard = Number(insertBoard.run(prototypeId, '登录页').lastInsertRowid);
  const orderBoard = Number(insertBoard.run(prototypeId, '订单列表').lastInsertRowid);
  const detailBoard = Number(insertBoard.run(prototypeId, '商品详情页').lastInsertRowid);
  const insertLink = db.prepare(
    `INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title) VALUES (?, ?, ?, ?, ?, ?)`
  );
  insertLink.run(docId, prototypeId, loginBoard, '登录页', 's-1', '登录页');
  insertLink.run(docId, prototypeId, orderBoard, '订单列表', 's-3', '订单列表');
  db.prepare(
    `INSERT INTO requirement_annotations (requirement_id, section_id, section_title, quote, prefix, suffix, start_offset, end_offset, color, note, created_by) VALUES (?, 's-1', '登录页', '旧登录正文', '', '', 0, 5, 'yellow', '复核', '管理员')`
  ).run(docId);

  const draftSections = [
    { title: '登录页', content: '独立短标题\n\n后续正文内容：手机号、验证码、登录按钮。', board_ids: [loginBoard] },
    { title: '订单列表', content: '旧订单正文。', board_ids: [orderBoard] },
    { title: '商品详情页', content: '商品图片、商品名称、销量、会员积分。', board_ids: [detailBoard] },
  ];

  /* ---------- 预检：匹配更新 / 内容未变跳过 / 新增 ---------- */
  const planResponse = await post('/draft-requirement/plan', {
    project_id: project!.id,
    target_requirement_id: docId,
    sections: draftSections,
  });
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json() as any;
  assert.equal(plan.sections[0].action, 'update');
  assert.equal(plan.sections[0].reason, 'exact_title');
  assert.equal(plan.sections[0].matched_section_id, 's-1');
  assert.equal(plan.sections[1].action, 'skip');
  assert.equal(plan.sections[1].unchanged, true);
  assert.equal(plan.sections[2].action, 'add');
  assert.deepEqual(plan.summary, { update: 1, add: 1, skip: 1, unchanged: 1, merged: 0 });

  /* ---------- 落库：更新 s-1（正文会诱发 outline 插入标题）、跳过 s-3、追加商品详情页 ---------- */
  const confirmResponse = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    target_requirement_id: docId,
    sections: [
      { ...draftSections[0], action: 'update', target_section_id: 's-1', target_section_title: '登录页' },
      { ...draftSections[1], action: 'skip' },
      { ...draftSections[2], action: 'add' },
    ],
    generate_points: true,
  });
  assert.equal(confirmResponse.status, 200);
  const confirmed = await confirmResponse.json() as any;
  assert.equal(confirmed.appended, true);
  assert.equal(confirmed.updated, 1);
  assert.equal(confirmed.added, 1);
  assert.equal(confirmed.skipped, 1);
  assert.equal(confirmed.annotations_affected, 1);
  assert.equal(confirmed.point_count, 1, '仅新增章节补建需求点');
  assert.equal(confirmed.points_updated, 1, '更新章节同步已有需求点');

  const saved = db.prepare(`SELECT raw_content FROM requirements WHERE id = ?`).get(docId) as { raw_content: string };
  // 更新正文 + outline 插入标题；下级小节保留；未更新章节原文保持
  assert.match(saved.raw_content, /## 登录页\n\n## 独立短标题\n\n后续正文内容：手机号、验证码、登录按钮。/);
  assert.match(saved.raw_content, /## 独立短标题/);
  assert.match(saved.raw_content, /## 登录-校验态\n\n校验正文/);
  assert.match(saved.raw_content, /## 订单列表\n\n旧订单正文。/);
  assert.match(saved.raw_content, /## 商品详情页\n\n商品图片、商品名称、销量、会员积分。\n$/);
  assert.equal(saved.raw_content.includes('旧登录正文'), false);

  // 章节序号：登录页 s-1、独立短标题 s-2、登录-校验态 s-3、订单列表 s-4、商品详情页 s-5
  const links = db.prepare(`SELECT board_id, section_id, section_title FROM requirement_board_links WHERE requirement_id = ? ORDER BY board_id`).all(docId) as Array<{ board_id: number; section_id: string; section_title: string }>;
  const linkByBoard = new Map(links.map((link) => [link.board_id, link]));
  assert.equal(linkByBoard.get(loginBoard)?.section_id, 's-1');
  assert.equal(linkByBoard.get(loginBoard)?.section_title, '登录页');
  assert.equal(linkByBoard.get(orderBoard)?.section_id, 's-4', 'outline 插入标题后订单列表序号顺延并重映射');
  assert.equal(linkByBoard.get(detailBoard)?.section_id, 's-5');
  // 批注保持在被更新章节上（正文变化由阅读器按引用文本兜底），标题快照同步
  const annotation = db.prepare(`SELECT section_id, section_title FROM requirement_annotations WHERE requirement_id = ?`).get(docId) as { section_id: string; section_title: string };
  assert.deepEqual(annotation, { section_id: 's-1', section_title: '登录页' });

  // 需求点：登录页同步描述、订单列表未动、商品详情页补建
  const points = db.prepare(`SELECT title, description FROM requirement_points WHERE requirement_id = ? ORDER BY sort, id`).all(docId) as Array<{ title: string; description: string }>;
  assert.deepEqual(points.map((point) => point.title), ['登录页', '订单列表', '商品详情页']);
  assert.match(points[0].description, /后续正文内容/);
  assert.equal(points[1].description, '旧订单描述');
  assert.match(points[2].description, /商品图片、商品名称、销量、会员积分/);

  /* ---------- 冲突守卫：新增章节与已有标题归一化重名 → 409 + 可定位清单 ---------- */
  const conflictResponse = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    target_requirement_id: docId,
    sections: [{ title: '第 5 章 订单列表', content: '另一个订单章节。', board_ids: [], action: 'add' }],
    generate_points: false,
  });
  assert.equal(conflictResponse.status, 409);
  const conflict = await conflictResponse.json() as any;
  assert.equal(conflict.code, 'section_title_conflict');
  assert.equal(conflict.conflict_sections[0].existing_section_id, 's-4');
  assert.equal(conflict.conflict_sections[0].existing_title, '订单列表');

  /* ---------- 并发守卫：目标章节标题快照不匹配 → 409 target_section_changed ---------- */
  const staleResponse = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    target_requirement_id: docId,
    sections: [{ title: '登录页', content: '再改一版。', board_ids: [], action: 'update', target_section_id: 's-1', target_section_title: '已被改掉的标题' }],
    generate_points: false,
  });
  assert.equal(staleResponse.status, 409);
  assert.equal((await staleResponse.json() as any).code, 'target_section_changed');

  /* ---------- 无变更：全部跳过 → noop，不写库、不报错 ---------- */
  const noopResponse = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    target_requirement_id: docId,
    sections: [{ ...draftSections[1], action: 'skip' }],
    generate_points: true,
  });
  assert.equal(noopResponse.status, 200);
  const noop = await noopResponse.json() as any;
  assert.equal(noop.noop, true);
  assert.equal(noop.updated, 0);
});

test('confirm 服务端兜底合并草稿内同标题章节：一次生成重复页面也只写一个章节', async () => {
  const dedupPrototype = Number(db.prepare(
    `INSERT INTO prototypes (project_id, name, source_type, endpoint_id) VALUES (?, '去重测试原型', 'images', ?)`
  ).run(project!.id, testEndpoint!.id).lastInsertRowid);
  const dedupBoard = Number(db.prepare(
    `INSERT INTO prototype_boards (prototype_id, name, image_path) VALUES (?, '商品详情页', '')`
  ).run(dedupPrototype).lastInsertRowid);
  const response = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    name: '去重测试文档',
    source_board_ids: [dedupBoard],
    sections: [
      { title: '商品详情页', content: '页面状态：已登录展示会员积分。', board_ids: [dedupBoard], action: 'add' },
      { title: '第 5 章 商品详情页', content: '页面状态：未登录展示普通会员积分。', board_ids: [dedupBoard], action: 'add' },
    ],
    generate_points: true,
  });
  assert.equal(response.status, 200);
  const result = await response.json() as any;
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 1, '被合并的重复章节计入跳过');
  assert.equal(result.point_count, 1);
  const doc = db.prepare(`SELECT id, raw_content FROM requirements WHERE name = '去重测试文档' ORDER BY id DESC LIMIT 1`).get() as { id: number; raw_content: string };
  assert.equal((doc.raw_content.match(/## 商品详情页/g) || []).length, 1);
  assert.match(doc.raw_content, /已登录展示会员积分/);
  assert.match(doc.raw_content, /未登录展示普通会员积分/);
  const pointCount = (db.prepare(`SELECT COUNT(*) AS n FROM requirement_points WHERE requirement_id = ?`).get(doc.id) as { n: number }).n;
  assert.equal(pointCount, 1);
});

test('跨原型守卫：目标文档属于原型 A 时，原型 B 的草稿既被预检提示也被确认接口拒绝', async () => {
  const insertPrototype = db.prepare(`INSERT INTO prototypes (project_id, name, source_type) VALUES (?, ?, 'images')`);
  const protoA = Number(insertPrototype.run(project!.id, '跨原型-小程序').lastInsertRowid);
  const protoB = Number(insertPrototype.run(project!.id, '跨原型-后台商家系统').lastInsertRowid);
  db.prepare(`UPDATE prototypes SET endpoint_id = ? WHERE id IN (?, ?)`).run(testEndpoint!.id, protoA, protoB);
  const insertBoard = db.prepare(`INSERT INTO prototype_boards (prototype_id, name, image_path) VALUES (?, ?, '')`);
  const boardA = Number(insertBoard.run(protoA, '首页').lastInsertRowid);
  const boardB = Number(insertBoard.run(protoB, '商品管理').lastInsertRowid);
  const docA = Number(db.prepare(
    `INSERT INTO requirements (project_id, name, version, description, created_by, endpoint_id, raw_content) VALUES (?, '跨原型-小程序 需求', '', '', '管理员', ?, ?)`
  ).run(project!.id, testEndpoint!.id, '## 首页\n\nA 原型正文。').lastInsertRowid);
  db.prepare(
    `INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title) VALUES (?, ?, ?, '首页', 's-1', '首页')`
  ).run(docA, protoA, boardA);

  const draftB = [{ title: '商品管理', content: 'B 原型正文：商品列表、新增商品。', board_ids: [boardB] }];

  /* ---------- 预检：明确指出目标文档与草稿分属不同原型 ---------- */
  const planResponse = await post('/draft-requirement/plan', {
    project_id: project!.id,
    target_requirement_id: docA,
    source_board_ids: [boardB],
    sections: draftB,
  });
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json() as any;
  assert.equal(plan.prototype_conflict, 'target_mismatch');
  assert.deepEqual(plan.draft_prototypes.map((item: any) => item.id), [protoB]);
  assert.deepEqual(plan.target_prototypes.map((item: any) => item.id), [protoA]);
  assert.equal(plan.suggested_requirement_id, null, 'B 原型还没有候选文档');

  /* ---------- 确认：硬性拒绝，目标文档逐字节不变 ---------- */
  const originalRaw = (db.prepare(`SELECT raw_content FROM requirements WHERE id = ?`).get(docA) as { raw_content: string }).raw_content;
  const rejected = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    target_requirement_id: docA,
    source_board_ids: [boardB],
    sections: [{ ...draftB[0], action: 'add' }],
    generate_points: true,
  });
  assert.equal(rejected.status, 409);
  const rejectedBody = await rejected.json() as any;
  assert.equal(rejectedBody.code, 'target_prototype_mismatch');
  assert.match(rejectedBody.error, /跨原型-小程序/);
  assert.match(rejectedBody.error, /跨原型-后台商家系统/);
  const afterRaw = (db.prepare(`SELECT raw_content FROM requirements WHERE id = ?`).get(docA) as { raw_content: string }).raw_content;
  assert.equal(afterRaw, originalRaw, '跨原型确认失败后不得写入任何内容');
  const docALinks = db.prepare(`SELECT COUNT(*) AS n FROM requirement_board_links WHERE requirement_id = ? AND prototype_id = ?`).get(docA, protoB) as { n: number };
  assert.equal(docALinks.n, 0, '不得给目标文档建立其他原型的画板绑定');

  /* ---------- 服务端任务 scope 优先：即使调用方不传 source_board_ids、章节也不标画板，仍按任务画板拦截 ---------- */
  const scopedTaskId = Number(db.prepare(
    `INSERT INTO requirement_extraction_tasks (project_id, requirement_id, created_by_user_id, status, kind, scope_json, result_json, created_at, updated_at)
     VALUES (?, 0, ?, 'succeeded', 'proto_doc', ?, '{}', datetime('now','localtime'), datetime('now','localtime'))`
  ).run(
    project!.id,
    admin!.id,
    JSON.stringify({ name: 'B 草稿', prototype_id: protoB, prototype_name: '跨原型-后台商家系统', board_ids: [boardB], board_names: ['商品管理'] })
  ).lastInsertRowid);
  const scopedRejected = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    target_requirement_id: docA,
    task_id: scopedTaskId,
    sections: [{ title: '商品管理', content: 'B 原型正文。', board_ids: [], action: 'add' }],
    generate_points: false,
  });
  assert.equal(scopedRejected.status, 409);
  assert.equal((await scopedRejected.json() as any).code, 'target_prototype_mismatch');

  /* ---------- 同一草稿改「新建文档」后可正常落库，并绑定到 B 原型 ---------- */
  const created = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    name: '跨原型-后台商家系统 需求',
    source_board_ids: [boardB],
    sections: [{ ...draftB[0], action: 'add' }],
    generate_points: false,
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.appended, false);
  assert.equal(createdBody.added, 1);
  const newLinks = db.prepare(`SELECT prototype_id FROM requirement_board_links WHERE requirement_id = ?`).all(createdBody.id) as Array<{ prototype_id: number }>;
  assert.deepEqual(newLinks.map((link) => link.prototype_id), [protoB]);

  /* ---------- 混入两个原型的画板：预检标记 mixed_draft，确认 400 拒绝 ---------- */
  const mixedSections = [
    { ...draftB[0], action: 'add' },
    { title: '首页', content: 'A 原型补充正文。', board_ids: [boardA], action: 'add' },
  ];
  const mixedPlan = await post('/draft-requirement/plan', {
    project_id: project!.id,
    source_board_ids: [boardA, boardB],
    sections: mixedSections,
  });
  const mixedPlanBody = await mixedPlan.json() as any;
  assert.equal(mixedPlanBody.prototype_conflict, 'mixed_draft');
  const mixedConfirm = await post('/draft-requirement/confirm', {
    project_id: project!.id,
    name: '混原型文档',
    source_board_ids: [boardA, boardB],
    sections: mixedSections,
    generate_points: false,
  });
  assert.equal(mixedConfirm.status, 400);
  assert.match((await mixedConfirm.json() as any).error, /多个原型/);
});

test('latest 草稿任务：返回任务视图并按项目过滤，其他项目的更新任务不能遮蔽本项目结果', async () => {
  let otherProject = db.prepare(`SELECT id FROM projects WHERE id != ? ORDER BY id LIMIT 1`).get(project!.id) as { id: number } | undefined;
  if (!otherProject) {
    otherProject = {
      id: Number(db.prepare(`INSERT INTO projects (name, code, description) VALUES ('草稿过滤测试项目', 'PROTO_DOC_FILTER_TEST', '')`).run().lastInsertRowid),
    };
  }
  const insertTask = db.prepare(
    `INSERT INTO requirement_extraction_tasks (project_id, requirement_id, created_by_user_id, status, kind, scope_json, result_json, created_at, updated_at)
     VALUES (?, 0, ?, 'succeeded', 'proto_doc', ?, ?, datetime('now','localtime'), datetime('now','localtime'))`
  );
  const ownTaskId = Number(insertTask.run(
    project!.id,
    admin!.id,
    JSON.stringify({ name: '本项目草稿', prototype_id: 9991, prototype_name: '本项目原型', board_ids: [7001], board_names: ['首页'] }),
    JSON.stringify({ title: '本项目草稿', sections: [{ title: '首页', content: '正文', board_ids: [7001] }], failures: [] })
  ).lastInsertRowid);
  insertTask.run(
    otherProject!.id,
    admin!.id,
    JSON.stringify({ name: '其他项目草稿', prototype_id: 9992, prototype_name: '其他原型', board_ids: [7002], board_names: ['列表'] }),
    JSON.stringify({ title: '其他项目草稿', sections: [{ title: '列表', content: '正文', board_ids: [7002] }], failures: [] })
  );

  const response = await fetch(`${base}/draft-requirement/latest?project_id=${project!.id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.task.id, ownTaskId, '必须返回本项目的任务，而不是 id 更大的其他项目任务');
  assert.equal(body.task.scope.prototype_id, 9991);
  assert.equal(body.task.scope.prototype_name, '本项目原型');
  assert.deepEqual(body.task.points.sections.map((section: any) => section.title), ['首页']);
  assert.equal(body.task.consumed, false);
});

test('lite 文档列表带回原型归属：前端据此把草稿默认落到同一原型的文档', async () => {
  const prototypeId = Number(db.prepare(
    `INSERT INTO prototypes (project_id, name, source_type) VALUES (?, '归属标记原型', 'images')`
  ).run(project!.id).lastInsertRowid);
  const boardId = Number(db.prepare(`INSERT INTO prototype_boards (prototype_id, name, image_path) VALUES (?, '首页', '')`).run(prototypeId).lastInsertRowid);
  const boundDocId = Number(db.prepare(
    `INSERT INTO requirements (project_id, name, version, description, created_by, raw_content) VALUES (?, '归属标记文档', '', '', '管理员', '## 首页\n\n正文')`
  ).run(project!.id).lastInsertRowid);
  const unboundDocId = Number(db.prepare(
    `INSERT INTO requirements (project_id, name, version, description, created_by, raw_content) VALUES (?, '无绑定文档', '', '', '管理员', '## 首页\n\n正文')`
  ).run(project!.id).lastInsertRowid);
  db.prepare(
    `INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title) VALUES (?, ?, ?, '首页', 's-1', '首页')`
  ).run(boundDocId, prototypeId, boardId);

  const response = await fetch(`${apiBase}/requirements?project_id=${project!.id}&lite=1`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const rows = await response.json() as Array<{ id: number; name: string; prototype_ids: number[] }>;
  const bound = rows.find((row) => row.id === boundDocId);
  assert.deepEqual(bound?.prototype_ids, [prototypeId]);
  const unbound = rows.find((row) => row.id === unboundDocId);
  assert.deepEqual(unbound?.prototype_ids, [], '没有任何章节-画板绑定的文档返回空数组');
});
