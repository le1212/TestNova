/** 版本实体 public API。 */
export {
  copyVersion,
  createVersion,
  createVersionRisk,
  deleteVersion,
  deleteVersionRisk,
  getVersionDetail,
  getVersionDiff,
  getVersionFailedCases,
  listVersionMembers,
  listVersionRisks,
  listVersions,
  patchVersionStatus,
  removeVersionCases,
  setVersionAssignments,
  setVersionMembers,
  updateVersion,
  updateVersionRisk,
} from './api/versions';
export { buildVersionView } from './lib/buildVersionView';
export type { VersionView } from './model/types';
export { VersionCard } from './ui/VersionCard';
export { VersionEditorModal } from './ui/VersionEditorModal';
export { VersionFailedDrawer } from './ui/VersionFailedDrawer';
export type { FailedCaseRow } from './ui/VersionFailedDrawer';
