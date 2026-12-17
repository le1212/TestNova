/** 缺陷实体 public API：标签、环境枚举、类型、表单载荷与粘贴解析。 */
export {
  STATUS_LABEL,
  STATUS_ACTION_LABEL,
  STATUS_COLOR,
  FAST_CLOSE_STATUSES,
  FAST_CLOSE_RESOLUTION_TYPES,
  OPEN_DEFECT_STATUSES,
  HANDLING_STATUSES,
  RESOLUTION_LABEL,
  SEVERITY_LABEL,
  normalizeSeverity,
  severityLabel,
  TYPE_LABEL,
  SOURCE_LABEL,
} from './config/labels';
export {
  OS_OPTIONS,
  BROWSER_OPTIONS,
  DEVICE_OPTIONS,
  withLegacyOption,
  environmentLabel,
} from './config/options';
export type { DefectEnvironmentOption } from './config/options';
export type {
  DefectStatus,
  DefectUser,
  DefectAttachment,
  DefectMeta,
  CustomFieldDefinition,
  CustomFieldValue,
  DefectFormValues,
} from './model/types';
export {
  labelsFromInput,
  attachmentPayload,
  evidenceFormValues,
  evidenceSnapshot,
  createDefectPayload,
  fetchDefectMeta,
  readDefectMeta,
  readProjectDefectOverview,
  searchProjectDefects,
  transitionDefect,
} from './api/defectApi';
export { parseDefectText, looksLikeStructuredDefect, extractDefectJson } from './lib/pasteParser';
export { readSharedDefect, verifySharedDefect } from './api/share';
export type { ParsedDefectText, PastedDefectFields } from './lib/pasteParser';
export {
  repairMojibakeName,
  attachmentUrl,
  attachmentThumbUrl,
  DefectAttachmentMedia,
  DefectAttachmentGallery,
} from './ui/attachment-media';
