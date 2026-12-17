/** 用例 AI 改进切片 public API：改进稿预览弹窗与起草/写回客户端。 */
export { default as CaseImproveModal } from './ui/CaseImproveModal';
export { runCaseImproveDraft, applyCaseImprovement } from './api/improveClient';
export type {
  CaseImproveCurrent,
  CaseImproveDraft,
  CaseImproveEvidence,
  CaseImproveFinding,
  CaseImproveTriage,
} from './ui/CaseImproveModal';
