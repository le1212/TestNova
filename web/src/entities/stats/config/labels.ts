/** 统计页展示常量：优先级色、场景类型文案、趋势目标、通过率色与覆盖率兜底。 */
export const PRIORITY_COLOR: Record<string, string> = { P0: '#c0392b', P1: '#d98e32', P2: '#2f4a7d', P3: '#8a8f98' };
export const SCENARIO_KIND_LABEL: Record<string, string> = { main: '主流程', alternative: '备选流', exception: '异常流' };
export const TREND_TARGET = 80;
export const rateColor = (rate: number) => (rate >= 80 ? '#2e8b57' : rate >= 50 ? '#d98e32' : '#c0392b');

export const EMPTY_SCENARIO_COVERAGE = {
  total: 0,
  point_covered: 0,
  point_rate: 0,
  e2e_covered: 0,
  e2e_rate: 0,
  scenarios: [],
};
