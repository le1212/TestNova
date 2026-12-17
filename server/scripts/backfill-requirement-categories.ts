/**
 * 存量需求点分类回填（一次性工具）：对分类为空的需求点，按章节标题由 AI 归到业务模块。
 * 只填空、不覆盖人工分类；默认 dry-run，加 --apply 才写库。
 * 用法：cd server && npx tsx scripts/backfill-requirement-categories.ts [--apply] [--requirements=24,25]
 */
import { db, now } from '../src/db.js';
import { jsonCompletion } from '../src/ai/client.js';
import { fallbackProtoCategory, sanitizeProtoCategory } from '../src/ai/protoDoc.js';

const apply = process.argv.includes('--apply');
const requirementsArg = process.argv.find((arg) => arg.startsWith('--requirements='));
const onlyIds = requirementsArg
  ? requirementsArg.slice('--requirements='.length).split(',').map(Number).filter((id) => Number.isInteger(id) && id > 0)
  : null;
const BATCH_SIZE = 50;

const system = `你是资深测试需求分析师。请把需求点按所属业务模块归档，只输出合法 JSON。
规则：category 是业务模块名（2-6 个字，例如「首页」「点单」「订单」「会员」「设置」），不是页面名；
同一业务模块下的需求点必须使用同一个分类名；不确定归属的需求点 category 留空，禁止硬凑。
输出 JSON：{"assignments":[{"id": 需求点编号数字, "category": "业务模块名"}]}。`;

const docs = db
  .prepare(
    `SELECT r.id, r.name, COUNT(p.id) AS empty_count
     FROM requirements r JOIN requirement_points p ON p.requirement_id = r.id
     WHERE COALESCE(TRIM(p.category), '') = ''
     GROUP BY r.id
     ORDER BY r.id`
  )
  .all() as Array<{ id: number; name: string; empty_count: number }>;
const targets = onlyIds ? docs.filter((doc) => onlyIds.includes(doc.id)) : docs;
if (!targets.length) {
  console.log('[backfill] 没有需要回填分类的文档');
  process.exit(0);
}

const updatePoint = db.prepare(
  `UPDATE requirement_points SET category = ?, updated_at = ?
   WHERE id = ? AND requirement_id = ? AND COALESCE(TRIM(category), '') = ''`
);

let totalUpdated = 0;
for (const doc of targets) {
  const points = db
    .prepare(
      `SELECT id, title FROM requirement_points
       WHERE requirement_id = ? AND COALESCE(TRIM(category), '') = ''
       ORDER BY sort, id`
    )
    .all(doc.id) as Array<{ id: number; title: string }>;
  const categories = new Map<number, string>();

  for (let start = 0; start < points.length; start += BATCH_SIZE) {
    const batch = points.slice(start, start + BATCH_SIZE);
    const list = batch.map((point) => `${point.id}. ${point.title}`).join('\n');
    try {
      const result = await jsonCompletion(`需求文档：${doc.name}\n需求点清单：\n${list}`, {
        system,
        max_tokens: 4000,
        temperature: 0.2,
        expectedKeys: ['assignments'],
      });
      const assignments = Array.isArray(result?.assignments) ? result.assignments : [];
      const byId = new Map(batch.map((point) => [point.id, point.title]));
      for (const raw of assignments as Array<{ id?: unknown; category?: unknown }>) {
        const id = Number(raw?.id);
        const title = byId.get(id);
        if (!title) continue;
        const category = sanitizeProtoCategory(raw?.category, title);
        if (category) categories.set(id, category);
      }
    } catch (error: any) {
      console.error(`[backfill] 文档 #${doc.id} 第 ${start + 1}-${start + batch.length} 个需求点归类失败：${error?.message || error}`);
    }
  }

  // 归类模型拒绝对「标题即模块名」的章节给分类：用短模块名兜底，避免留下缺口
  for (const point of points) {
    if (categories.has(point.id)) continue;
    const fallback = fallbackProtoCategory(point.title);
    if (fallback) categories.set(point.id, fallback);
  }

  const distribution = new Map<string, number>();
  for (const category of categories.values()) distribution.set(category, (distribution.get(category) || 0) + 1);
  console.log(`\n[backfill] #${doc.id} ${doc.name}：待回填 ${points.length}，归类成功 ${categories.size}`);
  console.log(`  分布：${[...distribution.entries()].map(([name, count]) => `${name}×${count}`).join('、') || '（无）'}`);

  if (!apply) {
    const preview = [...categories.entries()].slice(0, 8)
      .map(([id, category]) => `${points.find((point) => point.id === id)?.title || id} → ${category}`);
    if (preview.length) console.log(`  预览：${preview.join('；')}`);
    continue;
  }
  const written = db.transaction(() => {
    let count = 0;
    const timestamp = now();
    for (const [id, category] of categories) {
      count += Number(updatePoint.run(category, timestamp, id, doc.id).changes);
    }
    return count;
  })();
  totalUpdated += written;
  console.log(`  已写入 ${written} 条`);
}

console.log(`\n[backfill] ${apply ? `完成，写入 ${totalUpdated} 条` : 'dry-run 结束，加 --apply 写库'}`);
