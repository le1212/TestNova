/** 有界并发映射：结果按输入顺序排列；任务函数需自行兜住业务性失败，否则 Promise.all 整体拒绝。 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  // 空集合时不能起 0 个 worker 空转，Math.max 保证至少一个执行体在需要时被创建
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await fn(items[index], index);
      }
    })
  );
  return results;
}
