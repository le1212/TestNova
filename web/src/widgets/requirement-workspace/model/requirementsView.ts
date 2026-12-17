/** 需求管理页：视图上下文的组合类型。 */
import type { useRequirementsCore } from './useRequirementsCore';
import type { useRequirementsPointTools } from './useRequirementsPointTools';
import type { useRequirementsDocTools } from './useRequirementsDocTools';
import type { useRequirementsViewCallbacks } from './useRequirementsViewCallbacks';

export type RequirementsView =
  & ReturnType<typeof useRequirementsCore>
  & ReturnType<typeof useRequirementsPointTools>
  & ReturnType<typeof useRequirementsDocTools>
  & ReturnType<typeof useRequirementsViewCallbacks>;
