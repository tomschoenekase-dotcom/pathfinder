import { crmOutreachHistoryReadTools } from './crm-outreach-history'
import { venueAiConfigurationReadTool } from './ai-workload-configuration'
import { venueDistributionReadTool } from './venue-distribution'
import { engagementQuestionsList } from './engagement-questions'
import { venueBotConfigurationReadTools } from './venue-bot-configuration'
import type { OperatorReadTool } from '../registry'
import { controlTools } from './controls'
import { crmReadTools } from './crm'
import { crmAccountReadTools } from './crm-accounts'
import { crmCampaignReadTools } from './crm-campaigns'
import { crmOutreachContextReadTools } from './crm-outreach-context'
import { crmImportFieldTool } from './crm-import-field'
import { crmResumeImportTool } from './crm-import-resume'
import { crmImportReadTools } from './crm-imports'
import { crmMergeReadTools } from './crm-merges'
import { crmStageCsvImportTool } from './crm-csv-import'
import { billingReadTools } from './billing'
import { blockingQuestionReadTools } from './blocking-questions'
import { routineReadTools } from './routines'
import { accessReadTools } from './access'
import { companyReadTools } from './company'
import { discoveryReadTools } from './discovery'
import { manualReadTools } from './manual'
import { mailReadTools } from './mail'
import { mailReconciliationTools } from './mail-reconciliation'
import { onboardingReadTools } from './onboarding'
import { operationReadTools } from './operations'
import { reportReadTools } from './reports'
import { supportReadTools } from './support'
import { updateReadTools } from './updates'
import { venueContentReadTools } from './venue-content'
import { venuesCheckPackage } from './venue-package-check'
import { previewGuestEvidence } from './guest-evidence-preview'
import { venueReleaseReadTools } from './venue-releases'
import { venueSourceReadTools } from './venue-sources'
import { sourceConnectionReadTools } from './source-connections'
import { venueReadTools } from './venues'
import { guestModelReadTools } from './guest-model'
import { guideSettingsReadTools } from './guide-settings'
import { venueRecommendationReadTools } from './venue-recommendations'
import { liveDataReadTools } from './live-data'
import { secondLayerReadTools } from './second-layer'
import { venueAuditTrailReadTools } from './venue-audit-trail'
import { guideSpeedReadTools } from './guide-speed'
import { attentionReadTools } from './attention'
import { evidenceReadTools } from './evidence'

/** Every read tool the operator adds beside the built-in proposal, autonomy and appearance reads. */
export const OPERATOR_READ_TOOLS: readonly OperatorReadTool[] = [
  ...crmReadTools,
  ...crmOutreachHistoryReadTools,
  ...mailReadTools,
  ...mailReconciliationTools,
  ...crmAccountReadTools,
  ...crmOutreachContextReadTools,
  ...crmCampaignReadTools,
  ...crmImportReadTools,
  ...crmMergeReadTools,
  crmStageCsvImportTool,
  crmResumeImportTool,
  crmImportFieldTool,
  ...companyReadTools,
  ...reportReadTools,
  ...billingReadTools,
  ...routineReadTools,
  ...accessReadTools,
  ...venueReadTools,
  ...guestModelReadTools,
  ...guideSettingsReadTools,
  ...venueRecommendationReadTools,
  ...liveDataReadTools,
  ...secondLayerReadTools,
  ...venueAuditTrailReadTools,
  ...guideSpeedReadTools,
  ...venueBotConfigurationReadTools,
  venueAiConfigurationReadTool,
  venueDistributionReadTool,
  engagementQuestionsList,
  ...evidenceReadTools,
  ...attentionReadTools,
  ...venueSourceReadTools,
  ...sourceConnectionReadTools,
  ...venueContentReadTools,
  venuesCheckPackage,
  previewGuestEvidence,
  ...venueReleaseReadTools,
  ...supportReadTools,
  ...updateReadTools,
  ...manualReadTools,
  ...discoveryReadTools,
  ...onboardingReadTools,
  ...blockingQuestionReadTools,
  ...operationReadTools,
  ...controlTools,
]
