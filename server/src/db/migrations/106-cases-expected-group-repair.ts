import type { Migration } from './types.js';
import { repairFlattenedExpectedGroups } from '../../ai/caseExpectation.js';

/**
 * 存量修复：还原被 formatNumberedList 拍平的「步骤N预期：」分组预期。
 * 背景：/cases/import-ai 曾对 expected 统一调用 formatNumberedList，把 AI 生成的
 * 按步骤分组预期拆平成 1. 2. 3. 编号列表，分组结构在存储层被销毁。
 * 本迁移只做确定性指纹还原（见 repairFlattenedExpectedGroups），匹配不到指纹的行
 * 一律不动；幂等——还原后的文本不再是纯编号行，重跑无变化。
 */
export const casesExpectedGroupRepair: Migration = {
  version: 106,
  name: 'cases-expected-group-repair',
  up(db) {
    const rows = db
      .prepare(`SELECT id, expected FROM cases WHERE expected LIKE '%步骤%预期%'`)
      .all() as Array<{ id: number; expected: string }>;
    const update = db.prepare(`UPDATE cases SET expected = ? WHERE id = ? AND expected = ?`);
    let repaired = 0;
    const tx = db.transaction(() => {
      for (const row of rows) {
        const restored = repairFlattenedExpectedGroups(row.expected);
        if (!restored || restored === row.expected) continue;
        const result = update.run(restored, row.id, row.expected) as { changes?: number | bigint };
        repaired += Number(result.changes ?? 0);
      }
    });
    tx();
    if (repaired > 0) {
      console.log(`[migration 106] 还原被拍平的分组预期 ${repaired} 条`);
    }
  },
};
