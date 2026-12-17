/**
 * 用例模块回填（一次性工具）：按「端 → 需求点分类」建缺失模块，并把未归属模块的用例回填。
 * 建树/回填逻辑在 services/requirementModules.ts，本脚本只负责项目范围与 dry-run。
 * 用法：cd server && npx tsx scripts/backfill-case-modules.ts --project=18 [--apply]
 */
import { asyncDb } from '../src/db.js';
import type { AsyncQueryable } from '../src/db/async.js';
import {
  backfillCaseModulesFromPointsInTx,
  bootstrapRequirementModulesInTx,
} from '../src/modules/requirements/public.js';

const apply = process.argv.includes('--apply');
const projectArg = process.argv.find((arg) => arg.startsWith('--project='));
const projectId = Number(projectArg?.split('=')[1] || 0);
if (!Number.isInteger(projectId) || projectId <= 0) {
  console.error('缺少 --project=<项目 ID>');
  process.exit(1);
}

const run = async (tx: AsyncQueryable) => {
  // 脚本面向「补齐」：项目已有部分模块时也补缺失的分类模块（生成/导入路径默认只处理空项目）
  const bootstrap = await bootstrapRequirementModulesInTx(tx, projectId, { onlyWhenEmpty: false, auditUser: 'system' });
  const backfill = await backfillCaseModulesFromPointsInTx(tx, projectId);
  return { bootstrap, backfill };
};

const printResult = (result: Awaited<ReturnType<typeof run>>) => {
  const { bootstrap, backfill } = result;
  console.log(`[modules] 新建模块 ${bootstrap.created.length} 个，回填用例 ${backfill.updated} 条，未命中 ${backfill.unmatched} 条`);
  for (const item of bootstrap.created) {
    console.log(`  + ${item.parent_name ? `${item.parent_name} / ` : ''}${item.name}`);
  }
};

if (apply) {
  printResult(await asyncDb.tx(run));
  console.log('[modules] 已写库');
} else {
  try {
    await asyncDb.tx(async (tx) => {
      printResult(await run(tx));
      throw new Error('__dry_run_rollback__');
    });
  } catch (error: any) {
    if (error?.message !== '__dry_run_rollback__') throw error;
  }
  console.log('[modules] dry-run 结束（已回滚），加 --apply 写库');
}
