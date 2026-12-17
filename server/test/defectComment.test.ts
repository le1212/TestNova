/**
 * 缺陷评论服务：评论写入与动态留痕的原子性、@提及去重、边界校验、附件寻址校验。
 * 配方：隔离数据目录（TCM_DATA_DIR + chdir 先于 src import），断言落在内存库，不触碰真实数据。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-defect-comment-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const { ATTACH_DIR } = await import('../src/db/connection.js');
const { default: Database } = await import('better-sqlite3');
const { initializeSchema } = await import('../src/db/schema.js');
const { runMigrations } = await import('../src/db/migrations.js');
const { createAsyncDatabase } = await import('../src/db/async.js');
const { addDefectComment, DefectCommentError } = await import('../src/modules/defects/index.js');
const { persistInlineAttachment, InlineAttachmentError } = await import('../src/http/attachmentUpload.js');

/** 内存库夹具：项目 / 两名用户 / 一条缺陷 / 一名关注者。 */
function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`INSERT INTO projects (id, name) VALUES (1, '项目')`).run();
  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'alice', 'Alice', 'x', 'member')`).run();
  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role) VALUES (2, 'bob', 'Bob', 'x', 'member')`).run();
  db.prepare(`INSERT INTO defects (id, project_id, defect_no, title) VALUES (1, 1, 'BUG-1', '缺陷')`).run();
  db.prepare(`INSERT INTO defect_watchers (defect_id, user_id) VALUES (1, 2)`).run();
  return { db, database: createAsyncDatabase(db) };
}

test('评论与动态留痕同批落库', async () => {
  const { db, database } = fixture();
  await addDefectComment(1, { content: '复现步骤见附件' }, { id: 1, username: 'alice' }, database);
  const comment = db.prepare(`SELECT content, user_id FROM defect_comments WHERE defect_id = 1`).get() as { content: string; user_id: number };
  assert.equal(comment.content, '复现步骤见附件');
  assert.equal(comment.user_id, 1);
  const event = db.prepare(`SELECT action, user_id FROM defect_events WHERE defect_id = 1`).get() as { action: string; user_id: number };
  assert.equal(event.action, 'comment_added');
  assert.equal(event.user_id, 1);
});

test('审计写入失败时评论整体回滚', async () => {
  const { db, database } = fixture();
  db.exec(`CREATE TRIGGER fail_defect_event BEFORE INSERT ON defect_events BEGIN SELECT RAISE(ABORT, 'event blocked'); END;`);
  await assert.rejects(() => addDefectComment(1, { content: '会被回滚' }, { id: 1 }, database));
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM defect_comments`).get() as { n: number }).n, 0);
});

test('同一条评论重复 @ 同一账号只通知一次', async () => {
  const { db, database } = fixture();
  await addDefectComment(1, { content: '@bob 麻烦看下，@bob 补充了日志' }, { id: 1, username: 'alice' }, database);
  const mentions = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE defect_id = 1 AND type = 'mention'`).get() as { n: number };
  assert.equal(mentions.n, 1);
  const watcher = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE defect_id = 1 AND type = 'comment'`).get() as { n: number };
  assert.equal(watcher.n, 1);
});

test('空内容与不存在的缺陷分别返回 400 / 404', async () => {
  const { database } = fixture();
  await assert.rejects(
    () => addDefectComment(1, { content: '   ' }, { id: 1 }, database),
    (error: unknown) => error instanceof DefectCommentError && error.status === 400,
  );
  await assert.rejects(
    () => addDefectComment(404, { content: '内容' }, { id: 1 }, database),
    (error: unknown) => error instanceof DefectCommentError && error.status === 404,
  );
});

test('附件必须指向服务端已上传文件：本地路径与缺失文件被拒绝', async () => {
  const { db, database } = fixture();
  const invalid = [
    [{ name: 'x.png', path: 'C:\\Users\\someone\\evidence\\x.png' }],
    [{ name: 'x.png', stored_name: 'never-uploaded.png' }],
    [{ name: 'x.png', stored_name: '../escape.png' }],
  ];
  for (const attachments of invalid) {
    await assert.rejects(
      () => addDefectComment(1, { content: '证据', attachments }, { id: 1 }, database),
      (error: unknown) => error instanceof DefectCommentError && error.status === 400,
    );
  }
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM defect_comments`).get() as { n: number }).n, 0);
});

test('合法附件只落库可寻址字段，丢弃本地路径等多余键', async () => {
  const { db, database } = fixture();
  writeFileSync(join(ATTACH_DIR, 'uploaded-1.png'), Buffer.from('png'));
  await addDefectComment(1, {
    content: '证据',
    attachments: [{ uid: 'u1', name: '截图.png', stored_name: 'uploaded-1.png', size: 3, mime: 'image/png', path: 'C:\\secret\\x.png' }],
  }, { id: 1 }, database);
  const row = db.prepare(`SELECT attachments FROM defect_comments WHERE defect_id = 1`).get() as { attachments: string };
  assert.deepEqual(JSON.parse(row.attachments), [{ uid: 'u1', name: '截图.png', stored_name: 'uploaded-1.png', size: 3, mime: 'image/png' }]);
});

test('MCP 内联附件落盘为真实附件并可被评论引用', async () => {
  const { db, database } = fixture();
  const file = persistInlineAttachment({ name: '证据.png', mime: 'image/png', content_base64: Buffer.from('hello').toString('base64') });
  assert.match(file.stored_name, /^\d+_[a-f0-9]{8}_证据\.png$/);
  assert.equal(file.size, 5);
  assert.equal(file.mime, 'image/png');
  assert.ok(existsSync(join(ATTACH_DIR, file.stored_name)));
  await addDefectComment(1, { content: '证据', attachments: [file] }, { id: 1 }, database);
  const row = db.prepare(`SELECT attachments FROM defect_comments WHERE defect_id = 1`).get() as { attachments: string };
  assert.equal(JSON.parse(row.attachments)[0].stored_name, file.stored_name);
});

test('内联附件支持 data URL 前缀，空内容被拒绝', () => {
  const file = persistInlineAttachment({ name: 'x.png', mime: 'image/png', content_base64: `data:image/png;base64,${Buffer.from('abc').toString('base64')}` });
  assert.equal(file.size, 3);
  assert.throws(() => persistInlineAttachment({ name: 'x.png', content_base64: '   ' }), InlineAttachmentError);
  assert.throws(() => persistInlineAttachment({ name: 'x.png', content_base64: '' }), InlineAttachmentError);
});

test('内联附件超限与不可解码分支给出可行动错误', () => {
  // 长度预检：超过 20MB 对应的 base64 长度，在解码前就拒绝
  const oversize = 'A'.repeat(Math.ceil(20 * 1024 * 1024 * 4 / 3) + 16);
  assert.throws(
    () => persistInlineAttachment({ name: 'big.png', content_base64: oversize }),
    (error: any) => error instanceof InlineAttachmentError && /20MB/.test(error.message) && /上传接口/.test(error.message),
  );
  // 全部为非法 base64 字符：Node 解码得空 buffer，命中「无法解码」分支
  assert.throws(
    () => persistInlineAttachment({ name: 'bad.png', content_base64: '!!!!' }),
    (error: any) => error instanceof InlineAttachmentError && /无法解码/.test(error.message),
  );
});

test('内联附件文件名校验：反斜杠穿越被清洗，落盘不逃出附件目录', () => {
  // 安全评审实证的攻击形态：Windows 下 a\..\..\x 会被 path.join 归一化逃出 ATTACH_DIR
  const file = persistInlineAttachment({
    name: 'a\\..\\..\\evil.bat',
    content_base64: Buffer.from('x').toString('base64'),
  });
  assert.ok(!/[\\/]/.test(file.stored_name), `stored_name 必须是裸文件名: ${file.stored_name}`);
  const target = resolve(ATTACH_DIR, file.stored_name);
  assert.ok(target.startsWith(resolve(ATTACH_DIR) + sep), '文件必须落在附件目录内');
  assert.ok(existsSync(target));
  // 控制字符同样被清洗
  const controlled = persistInlineAttachment({
    name: 'bad\u0007name.png',
    mime: 'image/png',
    content_base64: Buffer.from('y').toString('base64'),
  });
  assert.ok(!/[\u0000-\u001f\u007f]/.test(controlled.stored_name));
});
