import { coreColumns } from './002-core-columns.js';
import { performanceK6 } from './116-performance-k6.js';
import { apiDefinitions } from './117-api-definitions.js';
import { organizations } from './118-organizations.js';
import { casesListIndexes } from './119-cases-list-indexes.js';
import { casesListIndexesRepair } from './120-cases-list-indexes-repair.js';
import { defaultOrgNamingRepair } from './122-default-org-naming-repair.js';
import { mockService } from './121-mock-service.js';
import { caseReview } from './123-case-review.js';
import { apiDefinitionSync } from './124-api-definition-sync.js';
import { mockDelayMode } from './125-mock-delay-mode.js';
import { dataIntegrity } from './009-data-integrity.js';
import { defectExecutionColumns } from './004-defect-execution.js';
import { mcpRequirementsCases } from './007-mcp-requirements-cases.js';
import { moduleHierarchy } from './008-module-hierarchy.js';
import { ownershipColumns } from './005-ownership.js';
import { recoverRunningTasks } from './001-recover-running-tasks.js';
import { requirementAnalysisColumns } from './003-requirement-analysis.js';
import { roundCases } from './006-round-cases.js';
import { executionWorkbench } from './010-execution-workbench.js';
import { automationWriteback } from './011-automation-writeback.js';
import { automationEnvironmentBaseUrl } from './012-automation-environment-base-url.js';
import { automationEnvironmentSnapshot } from './013-automation-environment-snapshot.js';
import { rbac } from './014-rbac.js';
import { defectNodeAssignments } from './015-defect-node-assignments.js';
import { defectNodeAssignmentBackfill } from './016-defect-node-assignment-backfill.js';
import { defectCommentAttachments } from './017-defect-comment-attachments.js';
import { normalizeDefectEventChanges } from './018-normalize-defect-event-changes.js';
import { standardizeDefectWorkflow } from './019-standardize-defect-workflow.js';
import { automationClosure } from './020-automation-closure.js';
import { playwrightScriptSource } from './021-playwright-script-source.js';
import { automationAssets } from './022-automation-assets.js';
import { caseCollaboration } from './023-case-collaboration.js';
import { apiTestAssertions } from './024-api-test-assertions.js';
import { executionDraftDefect } from './025-execution-draft-defect.js';
import { executionDraftAttachmentsRepair } from './026-execution-drafts-attachments-repair.js';
import { caseEndpointDimension } from './027-case-endpoint-dimension.js';
import { aiTodoCollaboration } from './028-ai-todo-collaboration.js';
import { apiCaseFolders } from './029-api-case-folders.js';
import { defectAttachments } from './030-defect-attachments.js';
import { roundCloseColumnsRepair } from './031-round-close-columns-repair.js';
import { testPointTraceability } from './032-test-point-traceability.js';
import { automationRunItemAssetColumnsRepair } from './033-automation-run-item-asset-columns.js';
import { automationRunsTriggerSourceRepair } from './034-automation-runs-trigger-source.js';
import { automationSessions } from './035-automation-sessions.js';
import { requirementScenarios } from './036-requirement-scenarios.js';
import { aiChatImages } from './037-ai-chat-images.js';
import { devTaskRequirementPoint } from './038-dev-task-requirement-point.js';
import { devTaskEndpoint } from './039-dev-task-endpoint.js';
import { requirementEndpoint } from './042-requirement-endpoint.js';
import { requirementAnnotations } from './040-requirement-annotations.js';
import { apiCaseScripts } from './041-api-case-scripts.js';
import { apiCaseFolderRegistry } from './050-api-case-folder-registry.js';
import { aiChunkBinaryVectors } from './043-ai-chunk-binary-vectors.js';
import { aiChunkDirtyQueue } from './044-ai-chunk-dirty-queue.js';
import { aiChunkMetaIndex } from './045-ai-chunk-meta-index.js';
import { apiCaseKnowledgeSource } from './046-api-case-knowledge-source.js';
import { apiCaseKnowledgeBackfill } from './047-api-case-knowledge-backfill.js';
import { requirementAnnotationAttachments } from './048-requirement-annotation-attachments.js';
import { caseImportSessions } from './049-case-import-sessions.js';
import { requirementAnnotationCommentReply } from './051-requirement-annotation-comment-reply.js';
import { defectSoftDelete } from './052-defect-soft-delete.js';
import { requirementCodes } from './053-requirement-codes.js';
import { roundPlanColumns } from './054-round-plan-columns.js';
import { versionRisks } from './055-version-risks.js';
import { requirementExtractionTasks } from './056-requirement-extraction-tasks.js';
import { importStructureTasks } from './057-import-structure-tasks.js';
import { requirementStructureCache } from './058-requirement-structure-cache.js';
import { requirementFixPlanCache } from './059-requirement-fixplan-cache.js';
import { projectMembersReset } from './060-project-members-reset.js';
import { testPointMergedFrom } from './061-test-point-merged-from.js';
import { requirementPointPolish } from './062-requirement-point-polish.js';
import { wechatBot } from './063-wechat-bot.js';
import { wechatBindingWatermark } from './064-wechat-binding-watermark.js';
import { wechatBindingScope } from './065-wechat-binding-scope.js';
import { wechatBindingMulti } from './066-wechat-binding-multi.js';
import { feishuBot } from './067-feishu-bot.js';
import { wechatBotOff } from './068-wechat-bot-off.js';
import { wecomBot } from './069-wecom-bot.js';
import { wecomMulti } from './070-wecom-multi-projects.js';
import { wecomWebhookUnique } from './071-wecom-webhook-unique.js';
import { docSummary } from './072-doc-summary.js';
import { decisionRuns } from './073-decision-runs.js';
import { caseAiSuggestions } from './074-case-ai-suggestions.js';
import { caseAuthorUserId } from './075-case-author-user-id.js';
import { prototypes } from './076-prototypes.js';
import { prototypeSyncColumns } from './077-prototype-sync-columns.js';
import { prototypeSyncWatch } from './078-prototype-sync-watch.js';
import { prototypeVisionIntegration } from './079-proto-vision-integration.js';
import { prototypeAutoSyncFingerprint } from './080-prototype-auto-sync-fingerprint.js';
import { prototypeDocPointsBackfill } from './081-proto-doc-points-backfill.js';
import { protoConsistencyPerPrototype } from './082-proto-consistency-per-prototype.js';
import { automationScenarioDomain } from './083-automation-scenario-domain.js';
import { automationRunNotification } from './084-automation-run-notification.js';
import { automationLegacyTablesDrop } from './085-automation-legacy-drop.js';
import { defectImportExport } from './086-defect-import-export.js';
import { defectImportBatchColumnRepair } from './087-defect-import-batch-column-repair.js';
import { gitlabRegression } from './088-gitlab-regression.js';
import { decisionEngineCleanup } from './089-decision-engine-cleanup.js';
import { regressionEvidenceChain } from './090-regression-evidence-chain.js';
import { pointPathMappings } from './091-point-path-mappings.js';
import { automationRunItemsForeignKeyRepair } from './092-automation-run-items-fk-repair.js';
import { automationRunItemsIndexRepair } from './093-automation-run-items-index-repair.js';
import { caseGenerationTasks } from './094-case-generation-tasks.js';
import { caseGenerationBatch } from './095-case-generation-batch.js';
import { prototypeEndpointBinding } from './096-prototype-endpoint-binding.js';
import { prototypeEndpointDocBackfill } from './097-prototype-endpoint-doc-backfill.js';
import { caseAiSuggestionSource } from './098-case-ai-suggestion-source.js';
import { executionCaseMaintenanceLogs } from './099-execution-case-maintenance-logs.js';
import { testPointDesignStructure } from './100-test-point-design-structure.js';
import { aiRuntimeControls } from './101-ai-runtime-controls.js';
import { requirementScenarioE2e } from './102-requirement-scenario-e2e.js';
import { requirementCoverageAudit } from './103-requirement-coverage-audit.js';
import { requirementCoverageDispositions } from './104-requirement-coverage-dispositions.js';
import { caseGenerationBatches } from './105-case-generation-batches.js';
import { casesExpectedGroupRepair } from './106-cases-expected-group-repair.js';
import { mcpOauth } from './107-mcp-oauth.js';
import { mcpOauthTokens } from './108-mcp-oauth-tokens.js';
import { mcpTokenUsage } from './109-mcp-token-usage.js';
import { mcpTokenScope } from './110-mcp-token-scope.js';
import { executionBackfillDrafts } from './111-execution-backfill-drafts.js';
import { aiUsageLog } from './112-ai-usage-log.js';
import { notificationDeepLinks } from './113-notification-deep-links.js';
import { notificationRoundDismissals } from './114-notification-round-dismissals.js';
import { notificationPreferences } from './115-notification-preferences.js';
import { defectLifecycleEnhancements } from './126-defect-lifecycle-enhancements.js';
import { openApiKeys } from './127-open-api-keys.js';
import { perfHotPathIndexes } from './128-perf-hot-path-indexes.js';
import { automationSchedules } from './129-automation-schedules.js';
import { recordsVersionCaseIndex } from './130-records-version-case-index.js';
import { defectSeverityNormalize } from './131-defect-severity-normalize.js';
import { executionBackfillDraftMeasuredCleanup } from './132-execution-backfill-draft-measured-cleanup.js';
import { aiDirtyTriggerConflictRepair } from './133-ai-dirty-trigger-conflict-repair.js';
import { aiDirtyProjectDeleteGuards } from './134-ai-dirty-project-delete-guards.js';

export const migrations = [
  recoverRunningTasks,
  coreColumns,
  requirementAnalysisColumns,
  defectExecutionColumns,
  ownershipColumns,
  roundCases,
  mcpRequirementsCases,
  moduleHierarchy,
  dataIntegrity,
  executionWorkbench,
  automationWriteback,
  automationEnvironmentBaseUrl,
  automationEnvironmentSnapshot,
  rbac,
  defectNodeAssignments,
  defectNodeAssignmentBackfill,
  defectCommentAttachments,
  normalizeDefectEventChanges,
  standardizeDefectWorkflow,
  automationClosure,
  playwrightScriptSource,
  automationAssets,
  caseCollaboration,
  apiTestAssertions,
  executionDraftDefect,
  executionDraftAttachmentsRepair,
  caseEndpointDimension,
  aiTodoCollaboration,
  apiCaseFolders,
  defectAttachments,
  roundCloseColumnsRepair,
  testPointTraceability,
  automationRunItemAssetColumnsRepair,
  automationRunsTriggerSourceRepair,
  automationSessions,
  requirementScenarios,
  aiChatImages,
  devTaskRequirementPoint,
  devTaskEndpoint,
  requirementAnnotations,
  apiCaseScripts,
  requirementEndpoint,
  aiChunkBinaryVectors,
  aiChunkDirtyQueue,
  aiChunkMetaIndex,
  apiCaseKnowledgeSource,
  apiCaseKnowledgeBackfill,
  requirementAnnotationAttachments,
  caseImportSessions,
  apiCaseFolderRegistry,
  requirementAnnotationCommentReply,
  defectSoftDelete,
  requirementCodes,
  roundPlanColumns,
  versionRisks,
  requirementExtractionTasks,
  importStructureTasks,
  requirementStructureCache,
  requirementFixPlanCache,
  projectMembersReset,
  testPointMergedFrom,
  requirementPointPolish,
  wechatBot,
  wechatBindingWatermark,
  wechatBindingScope,
  wechatBindingMulti,
  feishuBot,
  wechatBotOff,
  wecomBot,
  wecomMulti,
  wecomWebhookUnique,
  docSummary,
  decisionRuns,
  caseAiSuggestions,
  caseAuthorUserId,
  prototypes,
  prototypeSyncColumns,
  prototypeSyncWatch,
  prototypeVisionIntegration,
  prototypeAutoSyncFingerprint,
  prototypeDocPointsBackfill,
  protoConsistencyPerPrototype,
  automationScenarioDomain,
  automationRunNotification,
  automationLegacyTablesDrop,
  defectImportExport,
  defectImportBatchColumnRepair,
  gitlabRegression,
  decisionEngineCleanup,
  regressionEvidenceChain,
  pointPathMappings,
  automationRunItemsForeignKeyRepair,
  automationRunItemsIndexRepair,
  caseGenerationTasks,
  caseGenerationBatch,
  prototypeEndpointBinding,
  prototypeEndpointDocBackfill,
  caseAiSuggestionSource,
  executionCaseMaintenanceLogs,
  testPointDesignStructure,
  aiRuntimeControls,
  requirementScenarioE2e,
  requirementCoverageAudit,
  requirementCoverageDispositions,
  caseGenerationBatches,
  casesExpectedGroupRepair,
  mcpOauth,
  mcpOauthTokens,
  mcpTokenUsage,
  mcpTokenScope,
  executionBackfillDrafts,
  aiUsageLog,
  notificationDeepLinks,
  notificationRoundDismissals,
  notificationPreferences,
  performanceK6,
  apiDefinitions,
  organizations,
  casesListIndexes,
  casesListIndexesRepair,
  mockService,
  defaultOrgNamingRepair,
  caseReview,
  apiDefinitionSync,
  mockDelayMode,
  defectLifecycleEnhancements,
  openApiKeys,
  perfHotPathIndexes,
  automationSchedules,
  recordsVersionCaseIndex,
  defectSeverityNormalize,
  executionBackfillDraftMeasuredCleanup,
  aiDirtyTriggerConflictRepair,
  aiDirtyProjectDeleteGuards,
];
