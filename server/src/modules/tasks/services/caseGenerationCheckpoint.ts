/**
 * 用例生成批次断点：把“已成功生成的批次”从任务范围快照中摘出来，服务重启后按测试点覆盖复用。
 *
 * 关键约束：断点按“测试点下标集合”识别，不依赖批次序号。生成过程中一次失败拆批会从一个
 * 4 点批次拆成两个 2 点批次；重启后重新规划出的是原 4 点批次，只有用子批次的覆盖集合
 * 才能判断它已经完成，不会再把整批重跑一遍。
 */
export type CaseBatchMode = 'main' | 'refill';

export interface CaseBatchCheckpointEntry<T> {
  mode: CaseBatchMode;
  docKey: number | null;
  pointIndexes: number[];
  target: number;
  cases: T[];
}

export interface CaseBatchCoverage<T> {
  cases: T[];
  covered: Set<number>;
  coveredTarget: number;
}

/** 断点唯一键：同一任务内用模式+文档+点集合+目标条数定位一次成功生成。 */
export function caseBatchKey(entry: Pick<CaseBatchCheckpointEntry<unknown>, 'mode' | 'docKey' | 'pointIndexes' | 'target'>): string {
  return `${entry.mode}|${entry.docKey ?? 0}|${entry.pointIndexes.join(',')}|${entry.target}`;
}

/**
 * 从断点条目中挑出能覆盖目标批次的记录：
 * - 只接受模式、文档一致且点集合是目标批次子集的条目；条目 cases 无法按测试点拆分，
 *   因此「条目大于目标批次」（如批次粒度从父批 4 点改为单点批）时宁可整体不复用，
 *   也不能把其他测试点的用例重复计入本批；
 * - 按覆盖点数从大到小贪心选择，已有条目覆盖过的点不再计入，避免重复用例；
 * - 返回的 cases 顺序按条目入库顺序，保持结果稳定。
 */
export function selectCaseBatchCoverage<T>(
  entries: readonly CaseBatchCheckpointEntry<T>[],
  input: { mode: CaseBatchMode; docKey: number | null; pointIndexes: readonly number[] },
): CaseBatchCoverage<T> {
  const wanted = new Set(input.pointIndexes);
  const candidates = entries
    .filter((entry) =>
      entry.mode === input.mode
      && entry.docKey === input.docKey
      && entry.pointIndexes.length > 0
      && entry.pointIndexes.every((index) => wanted.has(index)))
    .sort((left, right) => right.pointIndexes.length - left.pointIndexes.length || right.target - left.target);

  const covered = new Set<number>();
  const cases: T[] = [];
  let coveredTarget = 0;
  for (const entry of candidates) {
    // 与已选条目有交叉时跳过：无法把一条用例拆回具体测试点，宁可不复用也不能重复计入
    if (entry.pointIndexes.some((index) => covered.has(index))) continue;
    entry.pointIndexes.forEach((index) => covered.add(index));
    cases.push(...entry.cases);
    // 按实际产出计数，而不是按计划目标：模型可能少产，恢复时要补足缺口
    coveredTarget += entry.cases.length;
  }
  return { cases, covered, coveredTarget };
}
