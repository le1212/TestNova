/** 用例实体 public API：状态标签、文本展示与粘贴解析。 */
export { CASE_STATUS_MAP } from './config/labels';
export { parseCaseTags } from './lib/tags';
export {
  splitNumberedLines,
  stripStepIndex,
  NumberedText,
  CaseExpectedText,
  CaseListText,
  parseExpectedStepGroups,
} from './lib/caseText';
export type { ExpectedStepGroup } from './lib/caseText';
export {
  parseCaseText,
  looksLikeStructuredCase,
  matchEndpointIds,
  inferEndpointIds,
  extractCaseJson,
} from './lib/pasteParser';
export type { ParsedCaseText, EndpointOptionLike, PastedCaseFields } from './lib/pasteParser';
export { caseFilterQueryParams } from './lib/caseFilterParams';
