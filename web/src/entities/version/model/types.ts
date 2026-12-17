/** 版本卡片视图模型：由列表接口原始行换算出的窗口/进度/状态。 */
export interface VersionView {
  raw: any;
  /** 本轮 = 最近「有执行记录」的轮次（无轮次时为用例集）：空轮不稀释统计 */
  total: number;
  executed: number;
  passed: number;
  /** 本轮按用例取最新结果后的失败数 */
  failed: number;
  skipped: number;
  blocked: number;
  /** 版本用例总数（version_cases） */
  versionTotal: number;
  /** 跨轮次按用例取最新结果后仍为失败的用例数，与失败清单接口口径一致 */
  openFailed: number;
  /** 版本累计口径：每个用例取全轮次最新结果 */
  cumulative: { executed: number; passed: number; failed: number; skipped: number; blocked: number };
  execRate: number;
  passRate: number | null;
  rounds: Array<{ id: number; name: string; status: string }>;
  hasRunning: boolean;
  /** 执行/通过统计的来源轮次名，用于卡片口径标注 */
  statsRoundName: string;
  released: boolean;
  stateKey: string;
  stateLabel: string;
  hasPlan: boolean;
  windowPct: number;
  windowLeft: string;
  windowOverdue: boolean;
  windowDue: boolean;
  lagging: boolean;
  lastActivity: string;
}
