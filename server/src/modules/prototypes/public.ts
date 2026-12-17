/** Prototypes 窄契约：原型仓储读模型与视觉/同步叶子能力，供需求、AI、设置模块使用；不含会反向依赖需求域的编排服务。 */
export type { PrototypeActor, UploadedFileRef, PrototypeUploadInput } from './services/shared.js';
export { boardAiImageDataUrl } from './services/aiImage.js';
export {
  countAnnotationsForSections,
  countDistinctBoardIdsForPrototype,
  deleteAnnotationsBySection,
  deleteBoardLinksBySection,
  deleteForeignBoardLinks,
  findProjectEndpointRef,
  findPrototypeById,
  findRequirementRawContent,
  listLinks,
  listProjectBoardCountsByPrototype,
  listProjectEndpointRefs,
  listProjectRequirementDocs,
  listPrototypeBoards,
  listPrototypes,
  listRequirementPrototypeLinkRows,
  remapSectionReferences,
  updateRequirementRawAndEndpoint,
} from './repositories/prototypes.js';
export type { RequirementPrototypeLinkRow } from './repositories/prototypes.js';
export { computeDirectoryFingerprint, resolveWatchedDirectory } from './services/watch.js';
