/**
 * 一次性修复：适用端维度上线前按「不分端」实例执行的结果，在用例后来标注适用端后
 * 会遗留在任何视图都展示不到的孤儿实例上。本脚本扫描全部轮次，把这类结果迁移到
 * 用例当前端实例（迁移规则见 migrateUnsplitInstanceResult）。
 * 用法（在 server 目录下）：npx tsx scripts/repair-null-endpoint-results.ts
 * 幂等：迁移后孤儿行消失，重复执行为空操作。
 */
import { asyncDb } from '../src/db.js';
import { migrateUnsplitInstanceResult, roundScope } from '../src/modules/execution/public.js';
import { roundInstancesForCase } from '../src/modules/cases/public.js';

const ORPHAN_WHERE = `
  WHERE result <> 'unexecuted' AND endpoint_id IS NULL
    AND EXISTS (SELECT 1 FROM case_endpoints ce WHERE ce.case_id = round_case_execution.case_id)`;

const orphanCount = async () => Number(
  (await asyncDb.get<{ n: number }>(`SELECT COUNT(*) AS n FROM round_case_execution ${ORPHAN_WHERE}`))?.n || 0,
);

const found = await orphanCount();
console.log(`发现 ${found} 条遗留在「不分端」实例上的已执行结果`);

const orphans = await asyncDb.all<{ round_id: number; case_id: number }>(`
  SELECT DISTINCT round_id, case_id FROM round_case_execution
  ${ORPHAN_WHERE}
  ORDER BY round_id, case_id
`);

for (const { round_id, case_id } of orphans) {
  const scope = await roundScope(Number(round_id));
  const instances = await roundInstancesForCase(Number(case_id), scope);
  await migrateUnsplitInstanceResult(asyncDb, Number(round_id), Number(case_id), instances);
}

const remaining = await orphanCount();
console.log(`迁移完成：${found - remaining} 条已迁移，${remaining} 条保留（用例当前仍无有效端实例）`);
await asyncDb.run(
  `INSERT INTO audit_logs (user, action, target, detail) VALUES (?, ?, ?, ?)`,
  ['system', 'repair_null_endpoint_results', 'round_case_execution', JSON.stringify({ found, migrated: found - remaining, remaining })],
);
