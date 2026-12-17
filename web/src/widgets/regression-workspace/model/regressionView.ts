/** 变更回归：视图上下文组合类型。 */
import type { useRegressionData } from './useRegressionData';
import type { useRegressionReview } from './useRegressionReview';
import type { useRegressionConfig } from './useRegressionConfig';
import type { useRegressionExpand } from './useRegressionExpand';

export type RegressionView =
  & ReturnType<typeof useRegressionData>
  & ReturnType<typeof useRegressionReview>
  & ReturnType<typeof useRegressionConfig>
  & ReturnType<typeof useRegressionExpand>;
