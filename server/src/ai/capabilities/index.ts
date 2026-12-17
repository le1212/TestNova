/**
 * AI 能力注册入口：新增能力时在这里登记一次，旧路由与统一入口都会走同一个 runner。
 */
import { registerCapability } from './registry.js';
import { caseInsightCapability } from './caseInsight.js';
import { defectSummaryCapability } from './defectSummary.js';
import { reportNarrativeCapability } from './reportNarrative.js';
import { failureTriageCapability } from './failureTriage.js';
import { testPointReviewCapability } from './testPointReview.js';
import { caseImproveDraftCapability } from './caseImproveDraft.js';
import { executionImproveDraftCapability } from './executionImproveDraft.js';
import { failureAnalysisCapability } from './failureAnalysis.js';
import { versionCaseSelectionCapability } from './versionCaseSelection.js';
import { defectDraftCapability } from './defectDraft.js';
import { testPointExtractionCapability } from './testPointExtraction.js';
import { caseGenerationCapability } from './caseGeneration.js';
import { scenarioExtractionCapability } from './scenarioExtraction.js';
import { scenarioCaseGenerationCapability } from './scenarioCaseGeneration.js';
import { apiCaseGenerationCapability } from './apiCaseGeneration.js';
import { requirementPointPolishCapability } from './requirementPointPolish.js';
import { requirementPointAnalysisCapability } from './requirementPointAnalysis.js';
import { docSummaryCapability } from './docSummary.js';
import { qualityFixPlanCapability } from './qualityFixPlan.js';
import { regressionMatchCapability } from './regressionMatch.js';
import { coverageReconciliationCapability } from './coverageReconciliation.js';

for (const capability of [caseInsightCapability, defectSummaryCapability, reportNarrativeCapability, failureTriageCapability, testPointReviewCapability, caseImproveDraftCapability, executionImproveDraftCapability, failureAnalysisCapability, versionCaseSelectionCapability, defectDraftCapability, testPointExtractionCapability, caseGenerationCapability, scenarioExtractionCapability, scenarioCaseGenerationCapability, apiCaseGenerationCapability, requirementPointPolishCapability, requirementPointAnalysisCapability, docSummaryCapability, qualityFixPlanCapability, regressionMatchCapability, coverageReconciliationCapability]) {
  registerCapability(capability);
}

export { getCapability, listCapabilities } from './registry.js';
export { CapabilityError, cancelJob, consumeJob, createJob, latestJob, readCapability, readJob, runCapability } from './runner.js';
export type { AiCapabilityDefinition, CapabilityContext, CapabilityResult, ResolvedCapabilityContext } from './types.js';
