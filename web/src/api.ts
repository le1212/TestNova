/** 兼容入口：HTTP 客户端已迁至 shared/api/client；保留显式转发，存量调用点不动。 */
export {
  setHttpErrorHandler,
  DEFAULT_TIMEOUT_MS,
  LONG_TIMEOUT_MS,
  http,
  download,
  triggerDownload,
  UPLOAD_MAX_MB,
  upload,
  downloadAttachment,
  buildModuleTree,
  moduleIdToPath,
} from './shared/api/client';
export type { UploadOptions, ModuleNode, ModuleTreeNode } from './shared/api/client';
