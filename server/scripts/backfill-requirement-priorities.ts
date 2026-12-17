/**
 * 需求点优先级回填（一次性工具）：对「疑似未评级」的文档（点数 ≥5 且 P2 占比 ≥90%，与质量体检同口径）
 * 由 AI 按业务关键性评级，只覆盖当前为默认 P2 的点，不碰人工调过的 P0/P1/P3。
 * 默认 dry-run，加 --apply 写库。
 * 用法：cd server && npx tsx scripts/backfill-requirement-priorities.ts --project=18 [--apply] [--requirements=24,25]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, now } from '../src/db.js';
import { jsonCompletion } from '../src/ai/client.js';

const apply = process.argv.includes('--apply');
const projectArg = process.argv.find((arg) => arg.startsWith('--project='));
const requirementsArg = process.argv.find((arg) => arg.startsWith('--requirements='));
const projectId = Number(projectArg?.split('=')[1] || 0);
const onlyIds = requirementsArg
  ? requirementsArg.slice('--requirements='.length).split(',').map(Number).filter((id) => Number.isInteger(id) && id > 0)
  : null;
const BATCH_SIZE = 50;
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

const system = `你是资深测试需求分析师。按业务关键性为需求点评级，只输出合法 JSON。
规则：P0 = 核心交易/支付/资金/登录鉴权等主流程；P1 = 重要业务功能（下单、订单状态、会员权益）；P2 = 一般展示与配置；P3 = 辅助或极少使用的页面。
同一文档内评级要拉开层次，不要全部同档。
输出 JSON：{"assignments":[{"id": 需求点编号数字, "priority": "P0|P1|P2|P3"}]}。`;

interface DocumentRow {
  id: number;
  name: string;
  total: number;
  p2: number;
}
const docs = db.prepare(`
  SELECT r.id, r.name, COUNT(p.id) AS total,
    SUM(CASE WHEN p.priority = 'P2' THEN 1 ELSE 0 END) AS p2
  FROM requirements r JOIN requirement_points p ON p.requirement_id = r.id
  WHERE r.project_id = ?
  GROUP BY r.id
  HAVING total >= 5 AND p2 * 1.0 / total >= 0.9
  ORDER BY r.id
`).all(projectId) as DocumentRow[];
const targets = onlyIds ? docs.filter((doc) => onlyIds.includes(doc.id)) : docs;
if (!targets.length) {
  console.log('[priority] 没有疑似未评级（P2 占比 ≥90%）的文档');
  process.exit(0);
}

const update = db.prepare(
  `UPDATE requirement_points SET priority = ?, updated_at = ?
   WHERE id = ? AND requirement_id = ? AND priority = 'P2'`
);
const backup: Array<{ id: number; priority: string }> = [];
let totalUpdated = 0;

for (const doc of targets) {
  const points = db.prepare(
    `SELECT id, title, category FROM requirement_points
     WHERE requirement_id = ? AND priority = 'P2' ORDER BY sort, id`
  ).all(doc.id) as Array<{ id: number; title: string; category: string | null }>;
  const ratings = new Map<number, string>();

  for (let start = 0; start < points.length; start += BATCH_SIZE) {
    const batch = points.slice(start, start + BATCH_SIZE);
    const list = batch.map((point) => `${point.id}. ${point.category ? `[${point.category}] ` : ''}${point.title}`).join('\n');
    try {
      const result = await jsonCompletion(`需求文档：${doc.name}\n需求点清单：\n${list}`, {
        system,
        max_tokens: 4000,
        temperature: 0.2,
        expectedKeys: ['assignments'],
      });
      const assignments = Array.isArray(result?.assignments) ? result.assignments : [];
      const validIds = new Set(batch.map((point) => point.id));
      for (const raw of assignments as Array<{ id?: unknown; priority?: unknown }>) {
        const id = Number(raw?.id);
        const priority = String(raw?.priority || '').trim().toUpperCase();
        if (validIds.has(id) && PRIORITIES.includes(priority)) ratings.set(id, priority);
      }
    } catch (error: any) {
      console.error(`[priority] 文档 #${doc.id} 第 ${start + 1}-${start + batch.length} 点评级失败：${error?.message || error}`);
    }
  }

  const distribution = new Map<string, number>();
  for (const priority of ratings.values()) distribution.set(priority, (distribution.get(priority) || 0) + 1);
  console.log(`\n[priority] #${doc.id} ${doc.name}：待评级 ${points.length}，评级成功 ${ratings.size}`);
  console.log(`  分布：${[...distribution.entries()].map(([name, count]) => `${name}×${count}`).join('、') || '（无）'}`);
  if (!apply) {
    const preview = [...ratings.entries()].filter(([, priority]) => priority !== 'P2').slice(0, 10)
      .map(([id, priority]) => `${points.find((point) => point.id === id)?.title || id} → ${priority}`);
    if (preview.length) console.log(`  非 P2 预览：${preview.join('；')}`);
    continue;
  }
  const written = db.transaction(() => {
    let count = 0;
    const timestamp = now();
    for (const [id, priority] of ratings) {
      const changes = Number(update.run(priority, timestamp, id, doc.id).changes);
      if (changes) {
        backup.push({ id, priority: 'P2' });
        count += changes;
      }
    }
    return count;
  })();
  totalUpdated += written;
  console.log(`  已写入 ${written} 条`);
}

if (apply) {
  // 备份落到仓库 data/backups（Windows 本机 /tmp 不可靠，且备份是本脚本唯一的回滚依据）
  const backupDir = join('data', 'backups');
  mkdirSync(backupDir, { recursive: true });
  const backupPath = join(backupDir, `backfill-priority-${Date.now()}.json`);
  writeFileSync(backupPath, JSON.stringify(backup, null, 2));
  db.prepare(`INSERT INTO audit_logs (user, action, target, detail, created_at) VALUES ('system', 'priority_backfill', ?, ?, datetime('now', 'localtime'))`)
    .run(`project:${projectId}`, `按业务关键性回填 ${totalUpdated} 个需求点优先级（原值备份 ${backupPath}）`);
  console.log(`\n[priority] 完成，写入 ${totalUpdated} 条；原值备份 ${backupPath}`);
} else {
  console.log('\n[priority] dry-run 结束，加 --apply 写库');
}
