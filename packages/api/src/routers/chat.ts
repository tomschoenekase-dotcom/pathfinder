import { guestQueryTiming, guestQueryTimingAsync } from '../lib/guest-query-timing'
import type { LocalLunaTierReceipt } from '@pathfinder/ai'
import { localGuestLunaPlannerProfile } from '../lib/guest-query-local-planner-profile'
import {
  guestRecommendationRetrievalLimit,
  partitionGuestRecommendationPlaces,
} from '../lib/guest-recommendation-candidates'
import {
  guestVisitRetrievalQuery,
  isGuestRecommendationQuery,
} from '../lib/guest-visit-retrieval-query'
import { createHash, randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'

import { TRPCError } from '@trpc/server'
import { parseChatAppearance } from '@pathfinder/contracts/chat-appearance'
import { guestReplyKindFromFallbackCode } from '@pathfinder/contracts/guest-reply-kind'
import {
  activeGuestActions,
  applyGuestActionMarkers,
  composeGuestActionBlocks,
  guestActionsAllowed,
  projectGuestActionStreamText,
  readGuestActionSettings,
  readStoredGuestActions,
  renderGuestActionPrompt,
  type GuestActionDefinition,
  type GuestActionPlacement,
  type GuestActionSettings,
} from '@pathfinder/contracts/guest-action-links'
import type { GuestResponseBlock, GuestResponsePlace } from '@pathfinder/contracts/guest-response'

import {
  AiGatewayError,
  AiRoutingError,
  AI_MODEL_REGISTRY,
  withAiRequestBudgetCeiling,
  generateTextForCapability,
  guestRuntimeOptionsFor,
  aiWorkloadConfigurationFingerprint,
  routeAiCapability,
  setAnthropicClientForTesting,
  type AnthropicMessagesClient,
} from '@pathfinder/ai'
import { searchGuestWebWithAccounting } from '@pathfinder/ai/guest-web-search-accounting'
import { emitEvent } from '@pathfinder/analytics'
import { CustomPersonalityBoundsSchema } from '@pathfinder/contracts'
import {
  assertVenueAiAvailable,
  applyNativeGuestContentRead,
  claimGuestChatTurnAction,
  failGuestChatTurnAction,
  finalizeGuestChatTurnAction,
  GuestChatReplayMetadata,
  GuestChatTurnActionError,
  isAiAdmissionControlError,
  isGuestConversationDisposed,
  searchKnowledgeByEmbedding,
  searchPlacesByEmbedding,
  markGuestChatProviderDispatchedAction,
  observeGuestChatProviderOperationAction,
  skipGuestChatProviderOperationAction,
  reserveGuestChatTurnAction,
  recordConversationInsightSignals,
  publishOperationalEvent,
  readAdjacentGuestChatContinuityAction,
  readAdjacentGuestPlaceIdentityPendingAction,
  readActiveUnhealthyAiProviders,
  resolveRuntimeAiWorkloadConfiguration,
  resolveNativeGuestReadSnapshotAction,
  type EffectivePublishedUniversalContent,
  type GuestChatFallbackCode,
  type GuestEvidenceState,
  type GuestTurnRuntime,
} from '@pathfinder/db'

import { logger } from '@pathfinder/config'
import { isFeatureEnabled, TOCHI_TENANT_FLAG_KEYS } from '@pathfinder/config/feature-flags'
import { GLOBAL_AI_UNAVAILABLE_MESSAGE } from '@pathfinder/config/incident-control'

import { mergeRouters, publicTRPCError, router } from '../core'
import type { TRPCContext } from '../context'
import { createApiAiUsageRecorder } from '../lib/api-ai-usage'
import { resolveSystemCharacterProjection } from '../lib/character-registry'
import { rollEngagementGate, selectAuthoredQuestion } from '../lib/engagement-questions'
import { findNearestPlaces } from '../lib/geo'
import { generateGuestQueryEmbedding } from '../lib/guest-query-embedding'
import { guestBeforeOpeningCue } from '../lib/guest-before-opening'
import { guestTodayStatusCue, guestTodayStatusEnabled } from '../lib/guest-today-status'
import {
  assembleGuestEvidence,
  guestEvidenceAssemblyForModel,
  guestEvidenceAssemblyMode,
  guestEvidenceRecordFromKnowledge,
  guestEvidenceRecordFromPlace,
  refineGuestEvidenceStateByAnswer,
  type GuestEvidenceAssembly,
  type GuestEvidenceRecord,
} from '../lib/guest-evidence-assembly'
import { guestAnswerShape, guestAnswerShapeRule } from '../lib/guest-evidence-answer-shape'
import { guestEvidenceExecution } from '../lib/guest-evidence-execution'
import { buildGuestPlaceCards, selectDisplayableGuestPlaceCards } from '../lib/guest-place-card'
import { readApprovedGuestPlaceMedia } from '../lib/guest-place-media'
import { checkRateLimit, checkRateLimitsOrdered } from '../lib/rate-limit'
import {
  buildVenueSystemPromptParts,
  escapeUntrustedPromptData,
  guestResponseIntentForMessage,
  guestVenueClock,
  isGuestHeightOrAgeRideQuestion,
} from '../lib/venue-context'
import { buildGuestRecommendationDecision } from '../lib/venue-recommendation-context'
import {
  enforceRecommendationDisclosure,
  renderRecommendationPromptBlock,
} from '../lib/venue-recommendation-prompt'
import { buildGuestCitations, selectGuestVisibleCitations } from '../lib/guest-citations'
import { decideGuestGeneralWebSearch } from '../lib/guest-general-web-policy'
import { resolveGuestGeneralWebConfiguration } from '../lib/guest-general-web-configuration'
import { projectGuestGeneralWebContext } from '../lib/guest-general-web-context'
import { loadGuestLiveDataContext } from '../lib/guest-live-data'
import { loadGuestSourceConnections } from '../lib/guest-source-connections'
import { loadGuestQuerySource, type GuestQuerySource } from '../lib/guest-query-source'
import {
  guestQueryChatExperimentEnabled,
  guestQuerySourcesAgree,
  prepareGuestChatQueryExperiment,
  type GuestChatQueryExperiment,
  type GuestDirectChatQuery,
} from '../lib/guest-query-chat-experiment'
import { buildGuestAnswerEvidenceBundle } from '../lib/guest-answer-evidence'
import {
  appendGuestAnswerCheckInstruction,
  createGuestAnswerCheckStreamGate,
  guestAnswerCheckMode,
  isGuestAnswerCheckEnabled,
  splitGuestAnswerCheck,
  summarizeGuestAnswerCheck,
} from '../lib/guest-answer-check'
import {
  GUEST_ANSWER_SHAPE_VERSION,
  appendGuestAnswerShapeInstruction,
  guestAnswerShapeMode,
  isGuestAnswerShapeEnabled,
} from '../lib/guest-answer-shape'
import { captureGuestEvidencePacket } from '../lib/guest-evidence-packet'
import { guestDirectoryVersion } from '../lib/guest-directory-index-loader'
import { parseFacetCollectionQuery } from '../lib/guest-facet-query'
import {
  selectGuestFacetCollection,
  admitGuestDynamicRecords,
} from '../lib/guest-facet-integration'
import { facetCoverage, recognizedStatementCountLines } from '../lib/guest-facet-evidence'
import { GUEST_DATED_TITLE_RULE, GUEST_DATED_TITLE_RULE_VERSION } from '../lib/guest-event-dates'
import { GUEST_RECORD_DATES_VERSION, guestRecordDatesEnabled } from '../lib/guest-record-dates'
import {
  GUEST_STATED_DATES_VERSION,
  guestStatedDatesForModel,
  guestStatedDatesMode,
} from '../lib/guest-stated-dates'
import { buildGuestGuideCoverage } from '../lib/guest-guide-coverage'
import {
  INTERRUPTED_VOICE_PREFIX,
  mergeGuestConversationEntries,
  projectGuestModelHistory,
} from '../lib/guest-conversation-history'
import {
  retrieveGuestKnowledge,
  type GuestKnowledgeRetrievalTrace,
} from '../lib/guest-knowledge-retrieval'
import { fuseGuestPlacesWithLexical } from '../lib/guest-place-lexical'
import {
  guestQuestionNamedRecords,
  mergeGuestQuestionEvidencePlaces,
  revalidateGuestQuestionEvidence,
  revalidateGuestQuestionPlaces,
  selectGuestQuestionEvidence,
} from '../lib/guest-question-evidence'
import { guestPlainDashes, guestPlainDashesStablePrefix } from '../lib/guest-plain-dashes'
import {
  selectGuestVenueIndexCoreKnowledge,
  prepareGuestVenueIndexCoreKnowledge,
} from '../lib/guest-venue-index'
import {
  buildGuestVenueGuidePrompt,
  expandGuestKnowledgeLinks,
  isPastDatedGuestEvent,
  loadGuestVenueDirectory,
  loadGuestVenueDirectoryCached,
  staleGuestGuideRecordIds,
  suppressStaleGuestDirectoryKnowledge,
  type GuestVenueDirectory,
  guestKnowledgeNamedPlaces,
} from '../lib/guest-venue-directory'
import {
  compatibleGuestPlaceIdentityCandidates,
  explicitlyNamedGuestPlaceLabels,
  guestPlaceIdentityKey,
  projectGuestPlaceIdentity,
} from '../lib/guest-place-identity'
import { resolveGuestPlaceIdentityFollowup } from '../lib/guest-place-identity-followup'
import {
  expandExplicitGuestPlaceIdentityCandidates,
  hasIncompleteGuestPlaceIdentityDiscovery,
  selectGuestPlaceIdentityContext,
} from '../lib/guest-place-identity-discovery'
import { captureConversationLearning } from '../lib/capture-conversation-learning'
import { requireGlobalAi } from '../middleware/require-global-ai'
import { ChatHistoryInput, ChatSendInput, ChatSessionInput } from '../schemas/chat'
import {
  LIVE_OPERATIONAL_UPDATE_ORDER_BY,
  liveOperationalUpdateWindowWhere,
} from '@pathfinder/contracts/operational-update-lifecycle'
import { MAX_GUEST_OPERATIONAL_UPDATES } from '../schemas/operational-update'
import { publicProcedure } from '../trpc'

function aiUnavailable(): TRPCError {
  return publicTRPCError({
    code: 'SERVICE_UNAVAILABLE',
    message: GLOBAL_AI_UNAVAILABLE_MESSAGE,
    publicCode: 'PROVIDER_UNAVAILABLE',
  })
}

function venueUnavailable(): TRPCError {
  return publicTRPCError({
    code: 'SERVICE_UNAVAILABLE',
    message: 'This venue guide is temporarily unavailable.',
    publicCode: 'CONTENT_UNAVAILABLE',
  })
}

function conversationDisposed(): TRPCError {
  return publicTRPCError({
    code: 'NOT_FOUND',
    message: 'This conversation is no longer available.',
    publicCode: 'CONTENT_UNAVAILABLE',
  })
}

function boundedGuestChatFallbackCode(error: unknown): GuestChatFallbackCode {
  if (!(error instanceof AiGatewayError)) return 'UNEXPECTED_FAILURE'
  if (error.code === 'provider-not-configured' || error.code === 'provider-client-initialization') {
    return 'PROVIDER_CONFIGURATION_REQUIRED'
  }
  if (error.code === 'provider-connection-error' || error.code === 'provider-connection-timeout') {
    return 'PROVIDER_CONNECTION_FAILED'
  }
  if (error.code === 'provider-user-abort' || error.code === 'provider-request-aborted') {
    return 'PROVIDER_REQUEST_ABORTED'
  }
  if (
    error.code === 'provider-incomplete-response' ||
    error.code === 'provider-invalid-response' ||
    error.code === 'provider-empty-response' ||
    error.code === 'invalid-structured-output'
  ) {
    return 'PROVIDER_INVALID_RESPONSE'
  }
  return 'PROVIDER_REQUEST_FAILED'
}

function guestChatTurnError(error: unknown): never {
  if (!(error instanceof GuestChatTurnActionError)) throw error
  const code =
    error.code === 'INVALID_INPUT'
      ? 'BAD_REQUEST'
      : error.code === 'IN_PROGRESS'
        ? 'TOO_MANY_REQUESTS'
        : error.code === 'UNKNOWN_PROVIDER_OUTCOME'
          ? 'SERVICE_UNAVAILABLE'
          : error.code === 'NOT_FOUND' || error.code === 'SESSION_DISPOSED'
            ? 'NOT_FOUND'
            : error.code === 'FAILED'
              ? 'PRECONDITION_FAILED'
              : 'CONFLICT'
  const publicCode =
    error.code === 'UNKNOWN_PROVIDER_OUTCOME'
      ? 'OUTCOME_AMBIGUOUS'
      : error.code === 'INVALID_INPUT'
        ? 'REJECTED'
        : error.code === 'IN_PROGRESS'
          ? 'RATE_LIMITED'
          : error.code === 'NOT_FOUND' || error.code === 'SESSION_DISPOSED'
            ? 'CONTENT_UNAVAILABLE'
            : error.code === 'FAILED'
              ? 'TRANSIENT_FAILURE'
              : 'REJECTED'
  throw publicTRPCError({ code, message: error.message, publicCode })
}

// ---------------------------------------------------------------------------
// Provider test seam (the production singleton is owned by @pathfinder/ai)
// ---------------------------------------------------------------------------

// Exported for test injection while provider ownership lives in @pathfinder/ai.
export function _setAnthropicClientForTesting(client: AnthropicMessagesClient | null): void {
  setAnthropicClientForTesting(client)
}

const NEAREST_PLACES_LIMIT = 8
// Question-evidence places join after this many retrieved places, inside the place limit above.
const QUESTION_EVIDENCE_RETRIEVED_PLACE_SLOTS = 5
// Semantic candidate pool; guest-knowledge-retrieval fuses it with lexical hits and applies the
// final per-question budget, so this must exceed that budget.
const KNOWLEDGE_ENTRIES_LIMIT = 12
const HISTORY_LIMIT = 10
const HISTORY_LOAD_LIMIT = 40
const ENGAGEMENT_ASKED_MARKER = '[[ENGAGEMENT_ASKED]]'
const SESSION_SYNC_GLOBAL_LIMIT = 3000
const SESSION_SYNC_SESSION_LIMIT = 120
const SESSION_SYNC_VENUE_LIMIT = 3000
const HISTORY_GLOBAL_LIMIT = 3000
const HISTORY_SESSION_LIMIT = 60
const HISTORY_VENUE_LIMIT = 3000
const CHAT_GLOBAL_INGRESS_LIMIT = 600
const CHAT_INGRESS_VENUE_LIMIT = 120

type ChatStreamSink = {
  onTextDelta: (
    delta: string,
    timings: { providerFirstTextMs: number | null; requestFirstTextMs: number },
  ) => void | Promise<void>
}

const chatStreamSink = new AsyncLocalStorage<ChatStreamSink>()

export function createGuestStreamingProjection(options: {
  onTextDelta: ChatStreamSink['onTextDelta']
}) {
  let providerText = ''
  let emittedLength = 0
  let providerFirstTextMs: number | null = null
  let requestFirstTextMs: number | null = null
  return {
    async pushDeterministic(text: string, timings: { requestFirstTextMs: number }) {
      if (!text) return
      requestFirstTextMs ??= timings.requestFirstTextMs
      await options.onTextDelta(text, { providerFirstTextMs: null, requestFirstTextMs })
    },
    async push(
      delta: string,
      timings: { providerFirstTextMs: number; requestFirstTextMs: number },
    ) {
      if (!delta) return
      providerText += delta
      // Guest action markers stream as their visible link text; a marker still being
      // written is held back, so the guest never sees action syntax or an action ID.
      // Dashes are rewritten as in the stored answer, once the word after each is complete.
      const visibleText = guestPlainDashes(
        guestPlainDashesStablePrefix(projectGuestActionStreamText(providerText)),
      )
      const markerIndex = visibleText.indexOf(ENGAGEMENT_ASKED_MARKER)
      let markerSafeLength = markerIndex >= 0 ? markerIndex : visibleText.length
      if (markerIndex < 0) {
        // Buffer only a suffix that could become the internal marker. Ordinary
        // short answers can stream immediately without waiting for another delta.
        for (
          let length = Math.min(visibleText.length, ENGAGEMENT_ASKED_MARKER.length - 1);
          length > 0;
          length -= 1
        ) {
          if (ENGAGEMENT_ASKED_MARKER.startsWith(visibleText.slice(-length))) {
            markerSafeLength -= length
            break
          }
        }
      }
      // Generation is token-bounded by the gateway. A second word cutoff can
      // hide a later qualification, so project all marker-safe provider text.
      const safePrefix = visibleText.slice(0, markerSafeLength).trimEnd()
      if (safePrefix.trim().length === 0) return
      providerFirstTextMs ??= timings.providerFirstTextMs
      requestFirstTextMs ??= timings.requestFirstTextMs
      if (safePrefix.length <= emittedLength) return
      const safeDelta = safePrefix.slice(emittedLength)
      emittedLength = safePrefix.length
      await options.onTextDelta(safeDelta, {
        providerFirstTextMs: providerFirstTextMs!,
        requestFirstTextMs: requestFirstTextMs!,
      })
    },
    providerFirstTextMs() {
      return providerFirstTextMs
    },
    requestFirstTextMs() {
      return requestFirstTextMs
    },
  }
}

class AsyncPushQueue<T> {
  private readonly values: T[] = []
  private wake: (() => void) | null = null
  private closed = false
  private failure: unknown = null

  push(value: T) {
    if (this.closed) return
    this.values.push(value)
    this.wake?.()
    this.wake = null
  }

  close() {
    this.closed = true
    this.wake?.()
    this.wake = null
  }

  fail(error: unknown) {
    this.failure = error
    this.close()
  }

  async *iterate(): AsyncGenerator<T, void, void> {
    while (!this.closed || this.values.length > 0) {
      if (this.values.length > 0) {
        yield this.values.shift() as T
        continue
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve
      })
    }
    if (this.failure) throw this.failure
  }
}

type PublicChatVenue = {
  slug: string
  chatShowPhotos: boolean
  chatShowLinks: boolean
  id: string
  tenantId: string
  name: string
  description: string | null
  guideNotes: string | null
  aiGuideNotes: string | null
  aiFeaturedPlaceId: string | null
  aiTone: string | null
  tonePreset: string | null
  tonePresetVersion: number | null
  responseDepth?: 'BRIEF' | 'BALANCED' | 'DETAILED' | null
  aiGuideName: string | null
  category: string | null
  guideMode: string | null
  defaultCenterLat: number | null
  defaultCenterLng: number | null
  isActive: boolean
  secondLayerEnabled: boolean
  secondLayerLabel: string
  secondLayerAccessKey: string | null
  customWarmth?: number | null
  customBrevity?: number | null
  customEnergy?: number | null
  customFormality?: number | null
  customInstruction?: string | null
  venueBotPresentationMode?: 'CLASSIC' | 'CHARACTER' | null
  venueBotCharacterKey?: string | null
  chatAppearance?: unknown
}

type ChatExperienceScope = 'PUBLIC' | 'SECOND_LAYER'

function authorizeChatExperience(
  venue: Pick<PublicChatVenue, 'tenantId' | 'secondLayerEnabled' | 'secondLayerAccessKey'>,
  session: TRPCContext['session'],
  secondLayerKey?: string,
): ChatExperienceScope {
  if (secondLayerKey === undefined) return 'PUBLIC'
  if (
    !venue.secondLayerEnabled ||
    venue.secondLayerAccessKey !== secondLayerKey ||
    session.userId === null ||
    session.activeTenantId !== venue.tenantId ||
    session.role === null
  ) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Venue experience not found',
    })
  }
  return 'SECOND_LAYER'
}

function elapsedMilliseconds(startedAt: number): number {
  return Math.max(0, Math.round(performance.now() - startedAt))
}

function stripEngagementMarker(text: string): {
  cleaned: string
  markerFound: boolean
} {
  const markerIndex = text.lastIndexOf(ENGAGEMENT_ASKED_MARKER)
  if (markerIndex === -1) {
    return { cleaned: text, markerFound: false }
  }
  return { cleaned: text.slice(0, markerIndex).trimEnd(), markerFound: true }
}

const NO_GUEST_ACTIONS: GuestActionSettings = {
  inlineLinks: false,
  buttons: false,
}

type GuestActionState = { settings: GuestActionSettings; stored: unknown[] }

/**
 * Reads the venue's guest action switches and approved catalog. Public guest experiences only;
 * a read failure degrades to "no actions" so an ordinary answer is never lost.
 */
async function loadGuestActionState(
  database: TRPCContext['db'],
  venue: { id: string; tenantId: string },
  experienceScope: ChatExperienceScope,
): Promise<GuestActionState | null> {
  if (experienceScope !== 'PUBLIC') return null
  try {
    // findMany keeps this optional read independent of the venue admission checks.
    const [row] = await database.venue.findMany({
      where: { id: venue.id, tenantId: venue.tenantId },
      select: { chatAppearance: true },
      take: 1,
    })
    if (!row) return null
    return {
      settings: readGuestActionSettings(row.chatAppearance),
      stored: readStoredGuestActions(row.chatAppearance),
    }
  } catch {
    logger.warn({ action: 'guest-actions-unavailable', venueId: venue.id })
    return null
  }
}

/** Re-resolves stored placements against the venue's current catalog and settings. */
function guestActionResponseBlocks(
  state: GuestActionState | null,
  turn: {
    response: string
    places: readonly unknown[]
    citations: ReturnType<typeof selectGuestVisibleCitations>
    actionPlacements?: readonly GuestActionPlacement[] | undefined
  },
): GuestResponseBlock[] | null {
  if (!state || !turn.actionPlacements?.length) return null
  return composeGuestActionBlocks({
    content: turn.response,
    placements: turn.actionPlacements,
    catalog: state.stored,
    settings: state.settings,
    now: new Date(),
    places: turn.places as GuestResponsePlace[],
    ...(turn.citations
      ? {
          citations: turn.citations.citations,
          citationsHeading: turn.citations.heading,
        }
      : {}),
  })
}

/** Stored citations stay complete for evidence; visitors see only the ones worth acting on. */
function guestCitationBlocks(
  visible: ReturnType<typeof selectGuestVisibleCitations>,
): GuestResponseBlock[] | null {
  return visible
    ? [
        {
          type: 'citations' as const,
          heading: visible.heading,
          citations: visible.citations,
        },
      ]
    : null
}

const admittedChatSendProcedure = publicProcedure
  .input(ChatSendInput)
  .use(async ({ ctx, input, next }) => {
    const chatIngressStartedAt = performance.now()
    const globalRateLimitStartedAt = performance.now()
    const globallyAllowed = await checkRateLimit(
      'ratelimit:chat:ingress:global',
      CHAT_GLOBAL_INGRESS_LIMIT,
      60,
    )
    const chatRateLimitMs = elapsedMilliseconds(globalRateLimitStartedAt)
    if (!globallyAllowed) {
      throw publicTRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Chat is receiving too many requests. Please try again in a moment.',
        publicCode: 'RATE_LIMITED',
      })
    }

    // Resolve the caller-provided venue before creating any caller-derived rate
    // keys. The fixed global gate above bounds invalid-ID database traffic and
    // prevents arbitrary venue IDs from expanding Redis key cardinality.
    const [chatVenue] = await ctx.db.$queryRaw<PublicChatVenue[]>`
      SELECT v.id,
             v.slug,
             v.chat_show_photos AS "chatShowPhotos",
             v.chat_show_links AS "chatShowLinks",
             v.tenant_id AS "tenantId",
             v.name,
             v.description,
             v.guide_notes AS "guideNotes",
             v.ai_guide_notes AS "aiGuideNotes",
             v.ai_featured_place_id AS "aiFeaturedPlaceId",
             v.ai_tone AS "aiTone",
             v.tone_preset AS "tonePreset",
             v.tone_preset_version AS "tonePresetVersion",
             v.ai_guide_name AS "aiGuideName",
             v.category,
             v.guide_mode AS "guideMode",
             v.default_center_lat AS "defaultCenterLat",
             v.default_center_lng AS "defaultCenterLng",
             v.is_active AS "isActive",
             v.chat_appearance AS "chatAppearance",
             v.second_layer_enabled AS "secondLayerEnabled",
             v.second_layer_label AS "secondLayerLabel",
             v.second_layer_access_key AS "secondLayerAccessKey",
             CASE WHEN vbc.personality_mode = 'CUSTOM' THEN pp.warmth END AS "customWarmth",
             CASE WHEN vbc.personality_mode = 'CUSTOM' THEN pp.brevity END AS "customBrevity",
             CASE WHEN vbc.personality_mode = 'CUSTOM' THEN pp.energy END AS "customEnergy",
             CASE WHEN vbc.personality_mode = 'CUSTOM' THEN pp.formality END AS "customFormality",
             CASE WHEN vbc.personality_mode = 'CUSTOM' THEN pp.custom_instruction END AS "customInstruction",
             vbc.presentation_mode AS "venueBotPresentationMode",
             vbc.character_key AS "venueBotCharacterKey",
             vbc.response_depth AS "responseDepth"
      FROM venues v
      LEFT JOIN venue_bot_configurations vbc
        ON vbc.venue_id = v.id AND vbc.tenant_id = v.tenant_id
      LEFT JOIN personality_profiles pp
        ON pp.id = vbc.personality_profile_id
       AND pp.tenant_id = v.tenant_id
       AND pp.status = 'ACTIVE'
      WHERE v.id = ${input.venueId}
      LIMIT 1
    `

    if (!chatVenue) {
      throw publicTRPCError({
        code: 'NOT_FOUND',
        message: 'Venue not found',
        publicCode: 'CONTENT_UNAVAILABLE',
      })
    }
    if (!chatVenue.isActive) throw venueUnavailable()

    const experienceScope = authorizeChatExperience(chatVenue, ctx.session, input.secondLayerKey)

    return next({
      ctx: {
        ...ctx,
        chatVenue,
        experienceScope,
        chatIngressStartedAt,
        chatRateLimitMs,
      },
    })
  })
  .use(async ({ ctx, input, next }) => {
    const venueRateLimitStartedAt = performance.now()
    const ingressAllowed = await checkRateLimit(
      `ratelimit:chat:ingress:venue:${ctx.chatVenue.id}`,
      CHAT_INGRESS_VENUE_LIMIT,
      60,
    )
    if (!ingressAllowed) {
      throw publicTRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'This venue is receiving too many requests. Please try again in a moment.',
        publicCode: 'RATE_LIMITED',
      })
    }

    const sessionAllowed = await checkRateLimit(
      `ratelimit:chat:session:${ctx.chatVenue.id}:${input.anonymousToken}`,
      60,
      3600,
    )
    if (!sessionAllowed) {
      throw publicTRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'You have reached the message limit. Please try again later.',
        publicCode: 'RATE_LIMITED',
      })
    }

    const venueAllowed = await checkRateLimit(`ratelimit:chat:venue:${ctx.chatVenue.id}`, 30, 60)
    if (!venueAllowed) {
      throw publicTRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'This venue is receiving too many requests. Please try again in a moment.',
        publicCode: 'RATE_LIMITED',
      })
    }

    return next({
      ctx: {
        ...ctx,
        chatRateLimitMs: ctx.chatRateLimitMs + elapsedMilliseconds(venueRateLimitStartedAt),
      },
    })
  })
  .use(requireGlobalAi)

// Backend-only content-gap detection (no guest-facing change, no extra model call).
// If even the best-matching place is semantically far from the question, the venue
// probably has no content for it. Reuses the retrieval distance we already compute.
// Cosine distance: 0 = identical, ~1 = orthogonal; ~0.55 ≈ similarity < ~0.45 for
// normalized OpenAI embeddings. NEEDS TUNING on real data before trusting the counts.
const LOW_CONFIDENCE_DISTANCE_THRESHOLD = 0.55

// Fallback heuristic for the geo/importance path, where there is no semantic score.
// Zero tokens — just pattern-matches the assistant reply for "no info" phrasing.
const NO_INFO_REPLY_PATTERN =
  /I don'?t have|I'?m not sure|check with (the )?(staff|front desk|reception)|couldn'?t find|don'?t have (that |any )?information|no information/i

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const chatSessionRouter = router({
  /**
   * Idempotent session creation / update. Call this when the visitor first
   * opens the chat page so a session row exists before the first message.
   */
  session: publicProcedure.input(ChatSessionInput).mutation(async ({ ctx, input }) => {
    const globallyAllowed = await checkRateLimit(
      'ratelimit:chat-session:ingress:global',
      SESSION_SYNC_GLOBAL_LIMIT,
      60,
    )
    if (!globallyAllowed) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many session updates.',
      })
    }

    const venueAllowed = await checkRateLimit(
      `ratelimit:chat-session:venue:${input.venueId}`,
      SESSION_SYNC_VENUE_LIMIT,
      60,
    )
    if (!venueAllowed) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many session updates.',
      })
    }

    const sessionAllowed = await checkRateLimit(
      `ratelimit:chat-session:session:${input.venueId}:${input.anonymousToken}`,
      SESSION_SYNC_SESSION_LIMIT,
      60,
    )
    if (!sessionAllowed) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many session updates.',
      })
    }

    // $queryRaw used here because this is a public cross-tenant lookup — the caller
    // only knows the venueId, not the tenantId. No tenant_id bind needed in the
    // WHERE because we are resolving the tenant FROM this row, not filtering by it.
    const [venue] = await ctx.db.$queryRaw<
      {
        id: string
        tenantId: string
        guideMode: string | null
        isActive: boolean
        secondLayerEnabled: boolean
        secondLayerAccessKey: string | null
      }[]
    >`
      SELECT id,
             tenant_id AS "tenantId",
             guide_mode AS "guideMode",
             is_active AS "isActive"
             ,second_layer_enabled AS "secondLayerEnabled"
             ,second_layer_access_key AS "secondLayerAccessKey"
      FROM venues WHERE id = ${input.venueId} LIMIT 1
    `

    if (!venue) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue not found' })
    }
    if (!venue.isActive) throw venueUnavailable()
    const experienceScope = authorizeChatExperience(venue, ctx.session, input.secondLayerKey)

    if (
      await isGuestConversationDisposed(
        {
          tenantId: venue.tenantId,
          venueId: input.venueId,
          anonymousToken: input.anonymousToken,
        },
        ctx.db,
      )
    ) {
      throw conversationDisposed()
    }

    const isNonLocation = venue.guideMode === 'non_location'
    const updateData: Record<string, unknown> = {
      lastActiveAt: new Date(),
      latestLat: isNonLocation ? null : (input.lat ?? null),
      latestLng: isNonLocation ? null : (input.lng ?? null),
    }
    if (input.visitorId !== undefined) updateData.visitorId = input.visitorId

    const session = await ctx.db.visitorSession.upsert({
      where: {
        venueId_anonymousToken: {
          venueId: input.venueId,
          anonymousToken: input.anonymousToken,
        },
        tenantId: venue.tenantId,
      },
      create: {
        tenantId: venue.tenantId,
        venueId: input.venueId,
        anonymousToken: input.anonymousToken,
        experienceScope,
        latestLat: isNonLocation ? null : (input.lat ?? null),
        latestLng: isNonLocation ? null : (input.lng ?? null),
        lastActiveAt: new Date(),
        ...(input.visitorId !== undefined ? { visitorId: input.visitorId } : {}),
        ...(experienceScope === 'PUBLIC' && input.entrySurface
          ? {
              entrySurface: input.entrySurface.toUpperCase() as 'DIRECT' | 'QR' | 'WEBSITE' | 'APP',
            }
          : {}),
      },
      update: updateData,
      select: { id: true, experienceScope: true },
    })

    if ((session.experienceScope ?? 'PUBLIC') !== experienceScope) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Chat session not found',
      })
    }

    return { sessionId: session.id }
  }),
})

const chatReadRouter = router({
  /**
   * Send a message and receive an AI response grounded in venue + location data.
   */
  send: admittedChatSendProcedure.mutation(async ({ ctx, input }) => {
    // Include public admission and rate gates in the first-text clock. Browser
    // click-to-text also includes transport and paint beyond this server span.
    const requestStartedAt = ctx.chatIngressStartedAt
    const admissionMs = elapsedMilliseconds(requestStartedAt)
    const rateLimitMs = ctx.chatRateLimitMs
    let turnSetupMs = 0
    let reservationMs = 0
    let claimMs = 0
    let configurationMs = 0
    let preEmbeddingMs = 0
    let embeddingMs = 0
    let retrievalMs = 0
    let promptAssemblyMs = 0
    let modelMs = 0
    let persistenceMs = 0
    const trimmedInput = input.message
    const venue = ctx.chatVenue
    const includeSecondLayer = ctx.experienceScope === 'SECOND_LAYER'

    if (
      await isGuestConversationDisposed(
        {
          tenantId: venue.tenantId,
          venueId: venue.id,
          anonymousToken: input.anonymousToken,
        },
        ctx.db,
      )
    ) {
      throw conversationDisposed()
    }

    const guideMode = venue.guideMode ?? 'location_aware'
    const callerLocation =
      input.lat !== undefined && input.lng !== undefined ? { lat: input.lat, lng: input.lng } : null
    const liveLocation = guideMode === 'location_aware' ? callerLocation : null
    const defaultCenterLat = venue.defaultCenterLat
    const defaultCenterLng = venue.defaultCenterLng
    const defaultLocation =
      defaultCenterLat != null && defaultCenterLng != null
        ? { lat: defaultCenterLat, lng: defaultCenterLng }
        : null
    const rankingLocation =
      guideMode === 'location_aware' ? (liveLocation ?? defaultLocation) : null
    const hasLiveLocation = liveLocation !== null

    // 2. Reserve an exact, monotonic session turn before any provider boundary.
    // Legacy callers may omit operationId, but only an explicit client UUID can be retried safely.
    const operationId = input.operationId ?? randomUUID()
    const turnRequest = {
      tenantId: venue.tenantId,
      venueId: input.venueId,
      anonymousToken: input.anonymousToken,
      requestId: operationId,
      visitorId: input.visitorId ?? null,
      message: trimmedInput,
      ...(input.entryPlaceId ? { entryPlaceId: input.entryPlaceId } : {}),
      ...(input.visitContext ? { visitContext: input.visitContext } : {}),
      language: input.language ?? null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      retainLocation: guideMode !== 'non_location',
      experienceScope: ctx.experienceScope,
      ...(ctx.experienceScope === 'PUBLIC' && input.entrySurface
        ? { entrySurface: input.entrySurface }
        : {}),
    }
    let reservation: Awaited<ReturnType<typeof reserveGuestChatTurnAction>>
    const reservationStartedAt = performance.now()
    try {
      reservation = await reserveGuestChatTurnAction({
        client: ctx.db,
        request: turnRequest,
      })
    } catch (error) {
      guestChatTurnError(error)
    }
    reservationMs = elapsedMilliseconds(reservationStartedAt)
    if (reservation.state === 'COMPLETE') {
      const visibleCitations = selectGuestVisibleCitations({
        visitorMessage: input.message,
        citations: reservation.citations,
      })
      const replayBlocks =
        guestActionResponseBlocks(await loadGuestActionState(ctx.db, venue, ctx.experienceScope), {
          ...reservation,
          citations: visibleCitations,
        }) ?? guestCitationBlocks(visibleCitations)
      return {
        response: reservation.response,
        replyKind: reservation.replyKind,
        assistantMessageId: reservation.assistantMessageId,
        sessionId: reservation.sessionId,
        places: reservation.places,
        citations: visibleCitations?.citations ?? [],
        ...(replayBlocks ? { blocks: replayBlocks } : {}),
        replayed: true,
      }
    }
    if (reservation.state === 'AMBIGUOUS') {
      throw publicTRPCError({
        code: 'PRECONDITION_FAILED',
        message:
          'The original provider outcome could not be committed. Start a new message; the original operation will not be repeated.',
        publicCode: 'OUTCOME_AMBIGUOUS',
      })
    }
    // This read is independent of the durable claim. Start it now so its
    // latency overlaps the claim, while still requiring the result before
    // deciding whether the embedding provider may be dispatched.
    const providerHealthPromise = readActiveUnhealthyAiProviders(ctx.db).then(
      (providers) => ({ ok: true as const, providers }),
      () => ({ ok: false as const }),
    )
    const claimId = randomUUID()
    let claimed: Awaited<ReturnType<typeof claimGuestChatTurnAction>>
    const claimStartedAt = performance.now()
    try {
      claimed = await claimGuestChatTurnAction({
        client: ctx.db,
        claim: {
          tenantId: venue.tenantId,
          venueId: input.venueId,
          anonymousToken: input.anonymousToken,
          requestId: operationId,
          turnId: reservation.turnId,
          claimId,
        },
      })
    } catch (error) {
      guestChatTurnError(error)
    }
    claimMs = elapsedMilliseconds(claimStartedAt)
    if (claimed.state === 'COMPLETE') {
      const visibleCitations = selectGuestVisibleCitations({
        visitorMessage: input.message,
        citations: claimed.citations,
      })
      const replayBlocks =
        guestActionResponseBlocks(await loadGuestActionState(ctx.db, venue, ctx.experienceScope), {
          ...claimed,
          citations: visibleCitations,
        }) ?? guestCitationBlocks(visibleCitations)
      return {
        response: claimed.response,
        replyKind: claimed.replyKind,
        assistantMessageId: claimed.assistantMessageId,
        sessionId: claimed.sessionId,
        places: claimed.places,
        citations: visibleCitations?.citations ?? [],
        ...(replayBlocks ? { blocks: replayBlocks } : {}),
        replayed: true,
      }
    }
    if (claimed.state !== 'GENERATING') {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Chat turn claim is incomplete.',
      })
    }
    const session = { id: claimed.sessionId }
    const embeddingInvocationId = claimed.providerOperations.find(
      (operation) => operation.kind === 'QUERY_EMBEDDING',
    )?.invocationId
    const generationInvocationId = claimed.providerOperations.find(
      (operation) => operation.kind === 'RESPONSE_GENERATION',
    )?.invocationId
    if (!embeddingInvocationId || !generationInvocationId) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Chat provider evidence is incomplete.',
      })
    }

    // 3. Embed the user query, load history, and fetch active alerts in parallel.
    //    Embedding may fail (e.g. no OPENAI_API_KEY) — null triggers geo fallback.
    const embeddingStartedAt = performance.now()
    turnSetupMs = elapsedMilliseconds(requestStartedAt)
    const embeddingAccounting = createApiAiUsageRecorder({
      db: ctx.db,
      tenantId: venue.tenantId,
      venueId: input.venueId,
      sessionId: session.id,
      feature: 'guest-chat-query-embedding',
      surface: 'guest-web',
    })
    const turnOperationBase = {
      tenantId: venue.tenantId,
      venueId: input.venueId,
      anonymousToken: input.anonymousToken,
      requestId: operationId,
      turnId: reservation.turnId,
      claimId,
    }
    // Keep one immutable release snapshot for this turn, and overlap that read
    // with adjacent-turn identity and provider-health checks.
    const nativeReadSnapshotPromise = resolveNativeGuestReadSnapshotAction({
      client: ctx.db,
      tenantId: venue.tenantId,
      venueId: input.venueId,
    }).then(
      (snapshot) => ({ ok: true as const, snapshot }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    // The claim already read the immutable turn sequence under its transaction.
    // Sequence one cannot have an adjacent predecessor, so avoid another
    // serialized transaction and lock before the first embedding dispatch.
    // Evidence assembly reads the same verified predecessor metadata in the same transaction.
    const evidenceAssemblyMode = guestEvidenceAssemblyMode()
    const continuity =
      claimed.turnSequence === 1
        ? null
        : evidenceAssemblyMode !== 'off'
          ? await readAdjacentGuestChatContinuityAction({
              client: ctx.db,
              claim: turnOperationBase,
              experienceScope: ctx.experienceScope,
            })
          : {
              pendingPlaceIdentity: await readAdjacentGuestPlaceIdentityPendingAction({
                client: ctx.db,
                claim: turnOperationBase,
                experienceScope: ctx.experienceScope,
              }),
              evidenceState: null,
            }
    const adjacentPending = continuity?.pendingPlaceIdentity ?? null
    const previousEvidenceState: GuestEvidenceState | null = continuity?.evidenceState ?? null
    let acceptedAdjacentIdentityName: string | null = null
    let effectiveIdentityQuery = trimmedInput
    if (adjacentPending) {
      const exactCandidates = await ctx.db.place.findMany({
        where: {
          tenantId: venue.tenantId,
          venueId: input.venueId,
          isActive: true,
          visibility: includeSecondLayer ? { in: ['PUBLIC', 'SECOND_LAYER'] } : 'PUBLIC',
          name: { equals: adjacentPending.requestedName, mode: 'insensitive' },
        },
        orderBy: [{ importanceScore: 'desc' }, { id: 'asc' }],
        take: 65,
        select: {
          id: true,
          name: true,
          type: true,
          itemType: true,
          shortDescription: true,
          longDescription: true,
          lat: true,
          lng: true,
          tags: true,
          areaName: true,
          hours: true,
          photoUrl: true,
          sourceType: true,
          sourceName: true,
          sourceUrl: true,
        },
      })
      // Exactly 65 rows means the bounded same-name universe may be truncated.
      // Do not turn that incomplete set into identity certainty.
      if (exactCandidates.length < 65) {
        const nativeReadResult = await nativeReadSnapshotPromise
        if (!nativeReadResult.ok) throw nativeReadResult.error
        const authorizedCandidates = applyNativeGuestContentRead({
          snapshot: nativeReadResult.snapshot,
          legacyPlaces: exactCandidates,
          legacyKnowledgeEntries: [],
        }).places
        const currentIdentity = await projectGuestPlaceIdentity({
          reader: ctx.db,
          query: adjacentPending.requestedName,
          tenantId: venue.tenantId,
          venueId: input.venueId,
          includeSecondLayer,
          places: authorizedCandidates.map(({ id, name, areaName }) => ({
            id,
            name,
            areaName,
          })),
        })
        const effectiveFollowup = resolveGuestPlaceIdentityFollowup({
          rawReply: trimmedInput,
          pending: adjacentPending,
          currentCandidates: currentIdentity.places,
        })
        if (effectiveFollowup) {
          effectiveIdentityQuery = effectiveFollowup
          acceptedAdjacentIdentityName = adjacentPending.requestedName
        }
      }
    }
    const retrievalQuery = guestVisitRetrievalQuery(effectiveIdentityQuery, input.visitContext)
    const recordGuestAiFailure = async (
      category:
        | 'provider-unavailable'
        | 'pre-dispatch-failure'
        | 'provider-failure'
        | 'route-exhausted',
      routeConfigurationVersion?: string,
    ) => {
      const routeExhausted = category === 'route-exhausted'
      await publishOperationalEvent({
        client: ctx.db,
        event: {
          tenantId: venue.tenantId,
          venueId: input.venueId,
          eventType: routeExhausted ? 'guest-chat.route-degraded' : `guest-chat.${category}`,
          sourceSubsystem: 'guest-chat',
          severity: routeExhausted || category === 'provider-failure' ? 'ERROR' : 'WARNING',
          title: routeExhausted ? 'Visitor chat used its safe fallback' : 'Guest guide AI failure',
          summary: routeExhausted
            ? 'Every configured guest-chat route candidate failed for this venue; the guest received the safe fallback response.'
            : 'A guest chat turn encountered a sanitized AI service failure.',
          actionRequired: routeExhausted || category === 'provider-failure',
          linkedObjectType: 'guest-chat-turn',
          linkedObjectId: reservation.turnId,
          recommendedAction: routeExhausted
            ? 'Review sanitized usage failures and recent chat reliability evidence before changing routing or incident controls.'
            : 'Inspect the turn and recent provider outcomes in Torchiko operations.',
          deduplicationKey: routeExhausted
            ? `guest-chat-route-degraded:${input.venueId}:${routeConfigurationVersion ?? 'unknown'}`
            : `guest-chat-failure:${reservation.turnId}:${category}`,
        },
      }).catch(() => undefined)
    }
    const providerHealthResult = await providerHealthPromise
    if (!providerHealthResult.ok) {
      await failGuestChatTurnAction({
        client: ctx.db,
        claim: { ...turnOperationBase, failureCode: 'PRE_DISPATCH_FAILURE' },
      })
      await recordGuestAiFailure('pre-dispatch-failure')
      throw publicTRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: 'The guide could not start this message. Please send it again in a moment.',
        publicCode: 'TRANSIENT_FAILURE',
      })
    }
    const unhealthyProviders = providerHealthResult.providers
    preEmbeddingMs = elapsedMilliseconds(embeddingStartedAt)
    let embeddingDispatched = false
    const queryEmbeddingPromise = unhealthyProviders.includes('openai')
      ? skipGuestChatProviderOperationAction({
          client: ctx.db,
          operation: { ...turnOperationBase, kind: 'QUERY_EMBEDDING' },
        })
          .then(() => null)
          .catch((error: unknown) => guestChatTurnError(error))
      : generateGuestQueryEmbedding(
          retrievalQuery,
          embeddingAccounting.sink,
          () =>
            assertVenueAiAvailable(ctx.db, {
              tenantId: venue.tenantId,
              venueId: input.venueId,
            }),
          embeddingAccounting.budgetGate,
          embeddingInvocationId,
          async () => {
            try {
              await markGuestChatProviderDispatchedAction({
                client: ctx.db,
                operation: { ...turnOperationBase, kind: 'QUERY_EMBEDDING' },
              })
              embeddingDispatched = true
            } catch (error) {
              guestChatTurnError(error)
            }
          },
        )
          .then(async (embedding) => {
            await observeGuestChatProviderOperationAction({
              client: ctx.db,
              operation: {
                ...turnOperationBase,
                kind: 'QUERY_EMBEDDING',
                outcomeCode: 'SUCCEEDED',
                usageReference: embeddingAccounting.usageEventIds().at(-1) ?? null,
              },
            })
            return embedding
          })
          .catch(async (error: unknown) => {
            if (error instanceof GuestChatTurnActionError) guestChatTurnError(error)
            if (!embeddingDispatched) {
              await failGuestChatTurnAction({
                client: ctx.db,
                claim: {
                  ...turnOperationBase,
                  failureCode: isAiAdmissionControlError(error)
                    ? 'AI_UNAVAILABLE'
                    : 'PRE_DISPATCH_FAILURE',
                },
              })
              if (isAiAdmissionControlError(error)) {
                await recordGuestAiFailure('provider-unavailable')
                throw aiUnavailable()
              }
              await recordGuestAiFailure('pre-dispatch-failure')
              throw publicTRPCError({
                code: 'SERVICE_UNAVAILABLE',
                message:
                  'The guide could not start this message. Please send it again in a moment.',
                publicCode: 'TRANSIENT_FAILURE',
              })
            }
            await observeGuestChatProviderOperationAction({
              client: ctx.db,
              operation: {
                ...turnOperationBase,
                kind: 'QUERY_EMBEDDING',
                outcomeCode: isAiAdmissionControlError(error)
                  ? 'ADMISSION_REJECTED'
                  : 'FAILED_FALLBACK',
              },
            })
            if (isAiAdmissionControlError(error)) {
              await failGuestChatTurnAction({
                client: ctx.db,
                claim: { ...turnOperationBase, failureCode: 'AI_UNAVAILABLE' },
              })
              await recordGuestAiFailure('provider-unavailable')
              throw aiUnavailable()
            }
            return null
          })
          .finally(() => {
            embeddingMs = elapsedMilliseconds(embeddingStartedAt)
          })

    const operationalNow = new Date()
    // The complete public directory; a failure only removes it from the prompt.
    const emptyDirectory: GuestVenueDirectory = {
      knowledge: [],
      places: [],
      incomplete: true,
    }
    let guideLoadStatus: 'READY' | 'LOAD_FAILED' | 'PROJECTION_MISMATCH' = 'READY'
    const loadedDirectoryPromise = loadGuestVenueDirectoryCached({
      reader: ctx.db,
      tenantId: venue.tenantId,
      venueId: input.venueId,
      includeSecondLayer,
      asOf: operationalNow,
    }).catch(() => {
      guideLoadStatus = 'LOAD_FAILED'
      logger.warn({ action: 'guest-directory-unavailable', venueId: venue.id })
      return emptyDirectory
    })
    const [
      queryEmbedding,
      historyDesc,
      voiceHistoryDesc,
      activeUpdates,
      tenantEngagement,
      engagementQuestions,
      nativeReadResult,
    ] = await Promise.all([
      queryEmbeddingPromise,
      ctx.db.message.findMany({
        where: {
          sessionId: session.id,
          tenantId: venue.tenantId,
          session: { dispositionOperationId: null },
        },
        orderBy: [{ sessionSequence: 'desc' }, { id: 'desc' }],
        take: HISTORY_LIMIT,
        select: {
          id: true,
          role: true,
          content: true,
          createdAt: true,
          sessionSequence: true,
        },
      }),
      ctx.db.voiceTranscriptSegment.findMany({
        where: {
          tenantId: venue.tenantId,
          venueId: venue.id,
          voiceSession: {
            visitorSessionId: session.id,
            tenantId: venue.tenantId,
            venueId: venue.id,
            visitorSession: { dispositionOperationId: null },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: HISTORY_LIMIT,
        select: {
          id: true,
          voiceSessionId: true,
          providerEventId: true,
          sequence: true,
          speaker: true,
          text: true,
          createdAt: true,
        },
      }),
      ctx.db.operationalUpdate.findMany({
        where: {
          venueId: input.venueId,
          tenantId: venue.tenantId,
          ...liveOperationalUpdateWindowWhere(operationalNow),
          ...(includeSecondLayer
            ? {}
            : {
                OR: [{ placeId: null }, { place: { visibility: 'PUBLIC' } }],
              }),
        },
        select: {
          id: true,
          updateType: true,
          severity: true,
          priority: true,
          title: true,
          body: true,
          redirectTo: true,
          place: { select: { name: true } },
        },
        orderBy: LIVE_OPERATIONAL_UPDATE_ORDER_BY,
        take: MAX_GUEST_OPERATIONAL_UPDATES,
      }),
      ctx.db.tenant.findUnique({
        where: { id: venue.tenantId },
        select: { engagementMode: true },
      }),
      ctx.db.engagementQuestion.findMany({
        where: { tenantId: venue.tenantId, isActive: true },
        select: {
          id: true,
          questionType: true,
          prompt: true,
          choiceOptions: true,
          intensity: true,
        },
      }),
      nativeReadSnapshotPromise,
    ])
    if (!nativeReadResult.ok) throw nativeReadResult.error
    const nativeReadSnapshot = nativeReadResult.snapshot

    if (
      historyDesc.length === 1 &&
      venue.venueBotPresentationMode === 'CHARACTER' &&
      venue.venueBotCharacterKey &&
      isFeatureEnabled('venueCharacterMode') &&
      isFeatureEnabled('characterRegistry') &&
      (venue.venueBotCharacterKey !== 'tochi' || isFeatureEnabled('tochiVenueCharacter')) &&
      resolveSystemCharacterProjection(venue.venueBotCharacterKey)
    ) {
      const requiredKeys = [
        TOCHI_TENANT_FLAG_KEYS.venueCharacterMode,
        TOCHI_TENANT_FLAG_KEYS.characterRegistry,
        ...(venue.venueBotCharacterKey === 'tochi'
          ? [TOCHI_TENANT_FLAG_KEYS.tochiVenueCharacter]
          : []),
      ]
      void ctx.db.tenantFeatureFlag
        .findMany({
          where: {
            tenantId: venue.tenantId,
            enabled: true,
            flagKey: { in: requiredKeys },
          },
          select: { flagKey: true },
        })
        .then((rows) => {
          const enabled = new Set(rows.map((row) => row.flagKey))
          if (requiredKeys.every((key) => enabled.has(key))) {
            return emitEvent({
              tenantId: venue.tenantId,
              venueId: input.venueId,
              eventType: 'character_chat_started',
              metadata: {
                sessionId: session.id,
                characterKey: venue.venueBotCharacterKey,
              },
            })
          }
          return undefined
        })
        .catch(() => undefined)
    }

    // 4. Retrieve relevant places and knowledge entries.
    //    When an embedding is available both searches run in parallel (same query embedding,
    //    no inter-dependency). Geo-nearest fallback for places when embedding is absent;
    //    Knowledge uses bounded lexical excerpts when embeddings are unavailable.
    const retrievalStartedAt = performance.now()
    const recommendationRetrievalLimit = guestRecommendationRetrievalLimit(
      effectiveIdentityQuery,
      input.visitContext,
      NEAREST_PLACES_LIMIT,
    )
    const entryPlacePromise =
      input.entryPlaceId && ctx.experienceScope === 'PUBLIC'
        ? ctx.db.place.findFirst({
            where: {
              id: input.entryPlaceId,
              tenantId: venue.tenantId,
              venueId: input.venueId,
              isActive: true,
              visibility: 'PUBLIC',
            },
            select: {
              id: true,
              name: true,
              type: true,
              itemType: true,
              shortDescription: true,
              longDescription: true,
              lat: true,
              lng: true,
              tags: true,
              areaName: true,
              hours: true,
              photoUrl: true,
              sourceType: true,
              sourceName: true,
              sourceUrl: true,
            },
          })
        : Promise.resolve(null)
    let relevantPlaces: Awaited<ReturnType<typeof searchPlacesByEmbedding>>
    let relevantKnowledgeEntries: Awaited<ReturnType<typeof searchKnowledgeByEmbedding>>
    let retrievalTrace: GuestKnowledgeRetrievalTrace | null = null
    // Lexical follow-up context only; the embedding still represents the current message.
    const previousGuestQuery =
      [...historyDesc]
        .sort((left, right) => right.sessionSequence - left.sessionSequence)
        .filter((row) => row.role === 'user')
        .map((row) => row.content)
        .find((content, index) => !(index === 0 && content === trimmedInput)) ?? null
    const venueClock = guestVenueClock(
      operationalNow,
      parseChatAppearance(venue.chatAppearance).timeZone,
    )
    const currentDate = venueClock.date
    const loadedDirectory = await loadedDirectoryPromise
    // The directory follows the same native-release projection as retrieved content.
    const directoryRead = applyNativeGuestContentRead({
      snapshot: nativeReadSnapshot,
      legacyPlaces: loadedDirectory.places,
      legacyKnowledgeEntries: loadedDirectory.knowledge.map((entry) => ({
        ...entry,
        distance: 0,
      })),
    })
    const effectiveDirectoryPath = directoryRead.path === 'NATIVE' ? 'NATIVE' : 'LEGACY'
    if (queryEmbedding) {
      const [places, knowledge] = await Promise.all([
        fuseGuestPlacesWithLexical({
          reader: ctx.db,
          query: retrievalQuery,
          previousQuery: previousGuestQuery,
          tenantId: venue.tenantId,
          venueId: input.venueId,
          includeSecondLayer,
          // Runs alongside the lexical place read inside the fusion helper.
          semanticPlaces: searchPlacesByEmbedding({
            queryEmbedding,
            venueId: input.venueId,
            tenantId: venue.tenantId,
            userLat: rankingLocation?.lat ?? null,
            userLng: rankingLocation?.lng ?? null,
            limit: recommendationRetrievalLimit,
            includeSecondLayer,
          }),
          limit: recommendationRetrievalLimit,
          userLat: rankingLocation?.lat ?? null,
          userLng: rankingLocation?.lng ?? null,
        }),
        retrieveGuestKnowledge({
          reader: ctx.db,
          query: retrievalQuery,
          previousQuery: previousGuestQuery,
          queryEmbedding,
          venueId: input.venueId,
          tenantId: venue.tenantId,
          includeSecondLayer,
          asOf: operationalNow,
          semanticSearch: () =>
            searchKnowledgeByEmbedding({
              queryEmbedding,
              venueId: input.venueId,
              tenantId: venue.tenantId,
              limit: KNOWLEDGE_ENTRIES_LIMIT,
              includeSecondLayer,
              asOf: operationalNow,
            }),
        }),
      ])
      relevantPlaces = hasLiveLocation
        ? places
        : places.map(({ distanceMeters, ...place }) => {
            void distanceMeters
            return place
          })
      relevantKnowledgeEntries = knowledge.entries
      retrievalTrace = knowledge.trace
    } else {
      const knowledge = await retrieveGuestKnowledge({
        reader: ctx.db,
        query: retrievalQuery,
        previousQuery: previousGuestQuery,
        queryEmbedding: null,
        venueId: input.venueId,
        tenantId: venue.tenantId,
        includeSecondLayer,
        asOf: operationalNow,
      })
      relevantKnowledgeEntries = knowledge.entries
      retrievalTrace = knowledge.trace
      const fallbackPlaces = await ctx.db.place.findMany({
        where: {
          venueId: input.venueId,
          tenantId: venue.tenantId,
          isActive: true,
          ...(includeSecondLayer ? {} : { visibility: 'PUBLIC' }),
        },
        select: {
          id: true,
          name: true,
          type: true,
          itemType: true,
          shortDescription: true,
          longDescription: true,
          lat: true,
          lng: true,
          tags: true,
          areaName: true,
          hours: true,
          photoUrl: true,
          sourceType: true,
          sourceName: true,
          sourceUrl: true,
          importanceScore: true,
        },
        orderBy: [{ importanceScore: 'desc' }, { id: 'asc' }],
        take: recommendationRetrievalLimit,
      })
      const importanceRankedPlaces = fallbackPlaces.map(({ importanceScore, ...place }) => {
        void importanceScore
        return place
      })
      if (rankingLocation) {
        const rankedPlaces = findNearestPlaces(
          rankingLocation.lat,
          rankingLocation.lng,
          importanceRankedPlaces,
          recommendationRetrievalLimit,
        )
        relevantPlaces = hasLiveLocation
          ? rankedPlaces
          : rankedPlaces.map(({ distanceMeters, ...place }) => {
              void distanceMeters
              return place
            })
      } else {
        relevantPlaces = importanceRankedPlaces
      }
    }
    const legacyEntryPlace = await entryPlacePromise
    const entryRead = legacyEntryPlace
      ? applyNativeGuestContentRead({
          snapshot: nativeReadSnapshot,
          legacyPlaces: [legacyEntryPlace],
          legacyKnowledgeEntries: [],
        })
      : null
    // In native mode the active immutable release is authoritative. A stale QR
    // ID that is absent from that release becomes ordinary unbound chat input.
    const entryPlace =
      nativeReadSnapshot.path === 'NATIVE'
        ? entryRead?.path === 'NATIVE'
          ? (entryRead.places[0] ?? null)
          : null
        : legacyEntryPlace
    const rejectedNativeEntryPlaceId =
      input.entryPlaceId && nativeReadSnapshot.path === 'NATIVE' && entryRead?.path !== 'NATIVE'
        ? input.entryPlaceId
        : null
    if (entryPlace) {
      relevantPlaces = [entryPlace, ...relevantPlaces.filter((place) => place.id !== entryPlace.id)]
    }
    const identityDiscovery = await expandExplicitGuestPlaceIdentityCandidates({
      reader: ctx.db,
      query: effectiveIdentityQuery,
      tenantId: venue.tenantId,
      venueId: input.venueId,
      includeSecondLayer,
      places: relevantPlaces,
      ...(acceptedAdjacentIdentityName ? { explicitLabels: [acceptedAdjacentIdentityName] } : {}),
    })
    const nativeRead = applyNativeGuestContentRead({
      snapshot: nativeReadSnapshot,
      // A scanned ID rejected by the active release cannot return through
      // lexical expansion if a separate compatibility candidate falls back.
      legacyPlaces: rejectedNativeEntryPlaceId
        ? identityDiscovery.places.filter((place) => place.id !== rejectedNativeEntryPlaceId)
        : identityDiscovery.places,
      legacyKnowledgeEntries: relevantKnowledgeEntries,
    })
    relevantPlaces = nativeRead.places
    if (entryPlace) {
      // Preserve the exact published entry projection even when an unrelated
      // compatibility candidate makes the broader collection fall back.
      relevantPlaces = [entryPlace, ...relevantPlaces.filter((place) => place.id !== entryPlace.id)]
    }
    relevantKnowledgeEntries = nativeRead.knowledgeEntries
    const effectiveCandidatePath = nativeRead.path === 'NATIVE' ? 'NATIVE' : 'LEGACY'
    if (guideLoadStatus === 'READY' && effectiveDirectoryPath !== effectiveCandidatePath)
      guideLoadStatus = 'PROJECTION_MISMATCH'
    let guestDirectory: GuestVenueDirectory =
      effectiveDirectoryPath === effectiveCandidatePath
        ? {
            places: directoryRead.places,
            knowledge: directoryRead.knowledgeEntries,
            incomplete: loadedDirectory.incomplete,
            ...(directoryRead.path === 'NATIVE' && nativeReadSnapshot.releaseId
              ? {
                  searchVersion: JSON.stringify([
                    venue.tenantId,
                    input.venueId,
                    includeSecondLayer,
                    'NATIVE',
                    nativeReadSnapshot.releaseId,
                  ]),
                }
              : loadedDirectory.searchVersion
                ? { searchVersion: loadedDirectory.searchVersion }
                : {}),
          }
        : emptyDirectory
    // Retrieval versions describe legacy reads only; never mix them into a native release.
    if (effectiveDirectoryPath === 'LEGACY' && effectiveCandidatePath === 'LEGACY') {
      guestDirectory = suppressStaleGuestDirectoryKnowledge({
        directory: guestDirectory,
        observedSources: retrievalTrace?.observedSources ?? [],
        admittedSourceIds: new Set(relevantKnowledgeEntries.map((entry) => entry.id)),
      }).directory
    }
    const evidenceStrategyEnabled = process.env.GUEST_GUIDE_STRATEGY === 'evidence'
    const indexCoreCandidates = evidenceStrategyEnabled
      ? selectGuestVenueIndexCoreKnowledge(guestDirectory, { currentDate })
      : []
    let indexCoreKnowledge = indexCoreCandidates
    if (evidenceStrategyEnabled && effectiveDirectoryPath === 'LEGACY') {
      indexCoreKnowledge = await revalidateGuestQuestionEvidence({
        reader: ctx.db,
        tenantId: venue.tenantId,
        venueId: input.venueId,
        includeSecondLayer,
        asOf: operationalNow,
        currentDate,
        knowledge: indexCoreCandidates,
      }).catch(() => {
        logger.warn({
          action: 'guest-index-core-revalidation-failed',
          venueId: venue.id,
        })
        return []
      })
      const preparedCore = prepareGuestVenueIndexCoreKnowledge({
        directory: guestDirectory,
        selected: indexCoreCandidates,
        current: indexCoreKnowledge,
        relevantKnowledgeEntries,
        currentDate,
      })
      guestDirectory = preparedCore.directory
      indexCoreKnowledge = preparedCore.coreKnowledge
      relevantKnowledgeEntries = preparedCore.relevantKnowledgeEntries
    }
    const normalizedQuery = trimmedInput.toLocaleLowerCase()
    relevantKnowledgeEntries = expandGuestKnowledgeLinks({
      entries: relevantKnowledgeEntries.filter(
        // A past dated event stays out of context unless the visitor names it.
        (entry) =>
          !isPastDatedGuestEvent(entry, currentDate) ||
          normalizedQuery.includes(entry.title.toLocaleLowerCase()),
      ),
      directory: guestDirectory,
      currentDate,
    })
    // Off by default: record dates change the cached prompt prefix for every model.
    const recordDatesEnabled = guestRecordDatesEnabled()
    const todayStatusEnabled = guestTodayStatusEnabled()
    if (recordDatesEnabled)
      logger.info({
        action: 'guest-chat.record-dates',
        tenantId: venue.tenantId,
        venueId: venue.id,
        version: GUEST_RECORD_DATES_VERSION,
      })
    // Off by default. "luna" reads the venue's configured guest model before the guide is built;
    // any failure leaves the marker off, and the later admission read stays authoritative.
    const statedDatesMode = guestStatedDatesMode()
    let statedDatesPrimaryModelKey: string | null = null
    if (statedDatesMode === 'luna')
      statedDatesPrimaryModelKey = await resolveRuntimeAiWorkloadConfiguration(
        { workloadId: 'guest-chat', tenantId: venue.tenantId, venueId: input.venueId },
        ctx.db,
      )
        .then((configuration) => configuration.primaryModelKey)
        .catch(() => null)
    const statedDatesEnabled = guestStatedDatesForModel(statedDatesMode, statedDatesPrimaryModelKey)
    if (statedDatesEnabled)
      logger.info({
        action: 'guest-chat.stated-dates',
        tenantId: venue.tenantId,
        venueId: venue.id,
        version: GUEST_STATED_DATES_VERSION,
        mode: statedDatesMode,
      })
    // Evidence assembly. The configuration read is reused and later checked against generation's.
    const evidenceConfiguration =
      evidenceAssemblyMode === 'luna'
        ? await resolveRuntimeAiWorkloadConfiguration(
            { workloadId: 'guest-chat', tenantId: venue.tenantId, venueId: input.venueId },
            ctx.db,
          )
        : null
    const evidenceAssemblyEnabled =
      guideLoadStatus === 'READY' &&
      guestEvidenceAssemblyForModel(evidenceAssemblyMode, evidenceConfiguration?.primaryModelKey)
    // Carried records are reauthorized and reloaded now, never taken from the earlier turn. A
    // record that fails the fences is unavailable this turn and leaves the cached guide too.
    let reloadedEvidenceRecords: GuestEvidenceRecord[] = []
    let unavailableEvidenceRefs: string[] = []
    let carriedEvidenceState: GuestEvidenceState | null = null
    if (evidenceAssemblyEnabled && previousEvidenceState && previousEvidenceState.refs.length) {
      // Until reload succeeds on this turn's read path, every carried ref is unavailable.
      // This also removes stale cached bodies after a read failure or native-path mismatch.
      unavailableEvidenceRefs = previousEvidenceState.refs.map((ref) => ref.ref)
      carriedEvidenceState = previousEvidenceState
      const idsOf = (prefix: 'knowledge:' | 'place:') =>
        previousEvidenceState.refs
          .filter((ref) => ref.ref.startsWith(prefix))
          .map((ref) => ref.ref.slice(prefix.length))
      try {
        const reloaded = await loadGuestVenueDirectory({
          reader: ctx.db,
          tenantId: venue.tenantId,
          venueId: input.venueId,
          includeSecondLayer,
          asOf: operationalNow,
          onlyIds: { knowledge: idsOf('knowledge:'), places: idsOf('place:') },
        })
        const projected = applyNativeGuestContentRead({
          snapshot: nativeReadSnapshot,
          legacyPlaces: reloaded.places,
          legacyKnowledgeEntries: reloaded.knowledge.map((entry) => ({ ...entry, distance: 0 })),
        })
        // A reload projected through a different read path than this turn's content is not
        // comparable; carry nothing rather than mix sources.
        if (projected.path === nativeRead.path) {
          reloadedEvidenceRecords = [
            ...projected.places.map(guestEvidenceRecordFromPlace),
            ...projected.knowledgeEntries.map((entry) =>
              guestEvidenceRecordFromKnowledge({
                ...entry,
                updatedAt: reloaded.knowledge.find((row) => row.id === entry.id)?.updatedAt ?? null,
              }),
            ),
          ]
          const present = new Set(reloadedEvidenceRecords.map((record) => record.ref))
          unavailableEvidenceRefs = previousEvidenceState.refs
            .map((ref) => ref.ref)
            .filter((ref) => !present.has(ref))
          carriedEvidenceState = previousEvidenceState
        }
      } catch {
        logger.warn({ action: 'guest-evidence-reload-unavailable', venueId: venue.id })
      }
      if (unavailableEvidenceRefs.length) {
        const gone = new Set(unavailableEvidenceRefs)
        guestDirectory = {
          ...guestDirectory,
          knowledge: guestDirectory.knowledge.filter((entry) => !gone.has(`knowledge:${entry.id}`)),
          places: guestDirectory.places.filter((place) => !gone.has(`place:${place.id}`)),
        }
        relevantKnowledgeEntries = relevantKnowledgeEntries.filter(
          (entry) => !gone.has(`knowledge:${entry.id}`),
        )
        relevantPlaces = relevantPlaces.filter((place) => !gone.has(`place:${place.id}`))
      }
    }
    const venueGuide = buildGuestVenueGuidePrompt(guestDirectory, {
      currentDate,
      recordDates: recordDatesEnabled,
      ...(statedDatesEnabled ? { statedDates: true } : {}),
      ...(evidenceStrategyEnabled ? { strategy: 'evidence' as const, indexCoreKnowledge } : {}),
    })
    // Whole guide records for every part of the question, ranked in memory over the same fenced,
    // projected and stale-suppressed guide. A DIRECTORY guide gains their full bodies, so a
    // governing condition past a record's first sentence still reaches the model; a FULL guide
    // already has every body and only gains the relevant topic names.
    const pinnedEntryPlaceId = entryPlace?.id ?? null
    const questionEvidence = selectGuestQuestionEvidence({
      query: retrievalQuery,
      previousQuery: previousGuestQuery,
      venueName: venue.name,
      directory: guestDirectory,
      mode: venueGuide.mode,
      currentDate,
      knowledgeInContext: relevantKnowledgeEntries,
      placesInContext: relevantPlaces,
      placesInContextLimit: NEAREST_PLACES_LIMIT,
      maxPlaces: Math.max(
        0,
        NEAREST_PLACES_LIMIT -
          (pinnedEntryPlaceId ? 1 : 0) -
          QUESTION_EVIDENCE_RETRIEVED_PLACE_SLOTS,
      ),
      // Recommendation and nearby questions keep their own place ranking and slots.
      allowPlaces: !hasLiveLocation && !isGuestRecommendationQuery(effectiveIdentityQuery),
    })
    // Records the visitor names exactly lead the evidence, whatever search ranked.
    const namedQuestion =
      venueGuide.mode !== 'NONE'
        ? guestQuestionNamedRecords({ query: trimmedInput, directory: guestDirectory, currentDate })
        : { places: [], knowledge: [] }
    namedQuestion.places = namedQuestion.places.filter((place) => place.id !== pinnedEntryPlaceId)
    questionEvidence.knowledge = [
      ...new Map(
        [...namedQuestion.knowledge, ...questionEvidence.knowledge].map((row) => [row.id, row]),
      ).values(),
    ]
    // Members a context record enumerates join as whole place records ahead of looser matches.
    const namedPlaces =
      venueGuide.mode === 'DIRECTORY' && !hasLiveLocation
        ? guestKnowledgeNamedPlaces({
            knowledge: [...relevantKnowledgeEntries, ...questionEvidence.knowledge],
            directory: guestDirectory,
          }).filter((place) => place.id !== pinnedEntryPlaceId)
        : []
    const leadingPlaces = [
      ...new Map([...namedQuestion.places, ...namedPlaces].map((row) => [row.id, row])).values(),
    ]
    if (leadingPlaces.length > 0)
      questionEvidence.places = [
        ...new Map(
          [...leadingPlaces, ...questionEvidence.places].map((row) => [row.id, row]),
        ).values(),
      ]
    const facetQuery = parseFacetCollectionQuery(trimmedInput)
    // Preserve the bounded pre-collection place priorities before broad facet candidates compete
    // for the same body budget. These keys never bypass current authority or final admission.
    const baselinePlaceKeys = mergeGuestQuestionEvidencePlaces({
      places: relevantPlaces.map(({ id }) => ({ id })),
      added: questionEvidence.places.map(({ id }) => ({ id })),
      pinnedId: pinnedEntryPlaceId,
      limit: NEAREST_PLACES_LIMIT,
      retrievedSlots: QUESTION_EVIDENCE_RETRIEVED_PLACE_SLOTS,
    })
      .slice(0, NEAREST_PLACES_LIMIT)
      .map(({ id }) => `place:${id}`)
    const facetCollection =
      facetQuery.recognized &&
      venueGuide.mode === 'DIRECTORY' &&
      !hasLiveLocation &&
      !isGuestRecommendationQuery(effectiveIdentityQuery) &&
      guideLoadStatus === 'READY' &&
      effectiveDirectoryPath === effectiveCandidatePath
        ? selectGuestFacetCollection({
            directory: guestDirectory,
            currentDate,
            constraints: facetQuery.constraints,
            governingKeys: [
              ...new Set([
                ...relevantKnowledgeEntries.map((row) => `knowledge:${row.id}`),
                ...questionEvidence.knowledge.map((row) => `knowledge:${row.id}`),
                ...indexCoreKnowledge.map((row) => `knowledge:${row.id}`),
              ]),
            ],
            maxChars: 30_000,
          })
        : null
    if (facetCollection) {
      questionEvidence.knowledge = [
        ...new Map(
          [...questionEvidence.knowledge, ...facetCollection.knowledge].map((row) => [row.id, row]),
        ).values(),
      ]
      questionEvidence.places = [
        ...new Map(
          [...questionEvidence.places, ...facetCollection.places].map((row) => [row.id, row]),
        ).values(),
      ]
    }
    const facetVersionScope = {
      reader: ctx.db,
      tenantId: venue.tenantId,
      venueId: input.venueId,
      includeSecondLayer,
      asOf: operationalNow,
    }
    // Metadata bracket begins BEFORE any collection hydration. NATIVE counts deliberately omitted.
    const facetVersionBefore =
      facetCollection &&
      effectiveDirectoryPath === 'LEGACY' &&
      guestDirectory.searchVersion &&
      !guestDirectory.incomplete
        ? await guestDirectoryVersion(facetVersionScope).catch(() => null)
        : null
    const factPlaceLimit = facetCollection
      ? Math.max(NEAREST_PLACES_LIMIT, relevantPlaces.length + questionEvidence.places.length)
      : NEAREST_PLACES_LIMIT + leadingPlaces.length
    // A mixed native entry projection must not be replaced by legacy compatibility text.
    const protectedNativeEntryId =
      entryPlace && nativeReadSnapshot.path === 'NATIVE' && directoryRead.path !== 'NATIVE'
        ? entryPlace.id
        : null
    const knowledgeToHydrate =
      venueGuide.mode === 'DIRECTORY'
        ? [
            ...new Map(
              [...relevantKnowledgeEntries, ...questionEvidence.knowledge].map((row) => [
                row.id,
                row,
              ]),
            ).values(),
          ]
        : questionEvidence.knowledge
    const placesToHydrate =
      venueGuide.mode === 'DIRECTORY'
        ? [
            ...new Map(
              [...relevantPlaces, ...questionEvidence.places]
                .filter((row) => row.id !== protectedNativeEntryId)
                .map((row) => [row.id, row]),
            ).values(),
          ]
        : questionEvidence.places
    // FULL guides only gain names of records already in the cached guide. Hydrated DIRECTORY bodies
    // are re-read live (in parallel with identity projection below), so a record changed or
    // withdrawn within the cache minute is never sent stale.
    const currentIndexCore = new Map(
      evidenceStrategyEnabled ? indexCoreKnowledge.map((entry) => [entry.id, entry]) : [],
    )
    const questionKnowledgePromise =
      venueGuide.mode === 'DIRECTORY' && effectiveDirectoryPath === 'LEGACY'
        ? revalidateGuestQuestionEvidence({
            reader: ctx.db,
            tenantId: venue.tenantId,
            venueId: input.venueId,
            includeSecondLayer,
            asOf: operationalNow,
            currentDate,
            // Core bodies already completed their live authority read for this generation.
            // A second read could otherwise disagree with the body still in the index.
            knowledge: evidenceStrategyEnabled
              ? knowledgeToHydrate.filter((entry) => !currentIndexCore.has(entry.id))
              : knowledgeToHydrate,
          })
            .catch((error: unknown) => {
              logger.warn({
                action: 'guest-question-evidence-revalidation-failed',
                venueId: venue.id,
                error: error instanceof Error ? error.message : String(error),
              })
              return []
            })
            .then((entries) => {
              if (!evidenceStrategyEnabled) return entries
              const refreshed = new Map(entries.map((entry) => [entry.id, entry]))
              return knowledgeToHydrate.flatMap((entry) => {
                const current = currentIndexCore.get(entry.id) ?? refreshed.get(entry.id)
                return current ? [current] : []
              })
            })
        : Promise.resolve(knowledgeToHydrate)
    const questionPlaces =
      effectiveDirectoryPath === 'LEGACY'
        ? await revalidateGuestQuestionPlaces({
            reader: ctx.db,
            tenantId: venue.tenantId,
            venueId: input.venueId,
            includeSecondLayer,
            places: placesToHydrate,
          }).catch(() => {
            logger.warn({
              action: 'guest-question-place-revalidation-failed',
              venueId: venue.id,
            })
            return []
          })
        : venueGuide.mode === 'DIRECTORY'
          ? placesToHydrate
          : questionEvidence.places
    if (venueGuide.mode === 'DIRECTORY' && effectiveDirectoryPath === 'LEGACY') {
      const current = new Map(questionPlaces.map((row) => [row.id, row]))
      relevantPlaces = relevantPlaces.flatMap((row) =>
        row.id === protectedNativeEntryId
          ? [row]
          : current.has(row.id)
            ? [{ ...row, ...current.get(row.id)! }]
            : [],
      )
    }
    relevantPlaces = mergeGuestQuestionEvidencePlaces({
      places: relevantPlaces,
      added: questionPlaces.map((place) => ({ ...place, distance: 1 })),
      pinnedId: pinnedEntryPlaceId,
      limit: factPlaceLimit,
      retrievedSlots: QUESTION_EVIDENCE_RETRIEVED_PLACE_SLOTS,
    })
    const directoryPrompt = venueGuide.prompt
    if (directoryPrompt.includes(GUEST_DATED_TITLE_RULE))
      logger.info({
        action: 'guest-chat.dated-title-marker',
        tenantId: venue.tenantId,
        venueId: venue.id,
        version: GUEST_DATED_TITLE_RULE_VERSION,
      })
    const guideCoverage = buildGuestGuideCoverage({
      guide: venueGuide,
      directory: guestDirectory,
      loadStatus: guideLoadStatus,
      projectionPath: directoryRead.path,
    })
    let placeIdentity = await projectGuestPlaceIdentity({
      reader: ctx.db,
      query: effectiveIdentityQuery,
      tenantId: venue.tenantId,
      venueId: input.venueId,
      includeSecondLayer,
      places: relevantPlaces.map(({ id, name, areaName }) => ({
        id,
        name,
        areaName,
      })),
    })
    const entryNameWasExplicit = Boolean(
      entryPlace &&
      explicitlyNamedGuestPlaceLabels(effectiveIdentityQuery, [entryPlace]).length > 0,
    )
    let boundEntryNameKey: string | null = null
    if (entryPlace && entryNameWasExplicit) {
      const entryNameKey = guestPlaceIdentityKey(entryPlace.name)
      const entryIdentity = placeIdentity.places.find((place) => place.id === entryPlace.id)
      const sameNameCandidates = placeIdentity.places.filter(
        (place) => guestPlaceIdentityKey(place.name) === entryNameKey,
      )
      const compatibleCandidates = compatibleGuestPlaceIdentityCandidates({
        query: effectiveIdentityQuery,
        candidates: sameNameCandidates,
      })
      if (entryIdentity && compatibleCandidates.some((place) => place.id === entryPlace.id)) {
        boundEntryNameKey = entryNameKey
        placeIdentity = {
          places: [
            entryIdentity,
            ...placeIdentity.places.filter(
              (place) =>
                place.id !== entryPlace.id && guestPlaceIdentityKey(place.name) !== entryNameKey,
            ),
          ],
          ambiguity:
            placeIdentity.ambiguity &&
            guestPlaceIdentityKey(placeIdentity.ambiguity.requestedName) === entryNameKey
              ? null
              : placeIdentity.ambiguity,
        }
      }
    }
    const unresolvedSaturatedLabelKeys = boundEntryNameKey
      ? new Set(
          [...identityDiscovery.saturatedLabelKeys].filter(
            (labelKey) => labelKey !== boundEntryNameKey,
          ),
        )
      : identityDiscovery.saturatedLabelKeys
    const placeIdentityDiscoveryIncomplete = hasIncompleteGuestPlaceIdentityDiscovery({
      query: effectiveIdentityQuery,
      places: relevantPlaces,
      saturatedLabelKeys: unresolvedSaturatedLabelKeys,
    })
    const recommendationSelection = partitionGuestRecommendationPlaces({
      query: effectiveIdentityQuery,
      visitContext: input.visitContext,
      places: relevantPlaces,
      identityUnresolved: Boolean(placeIdentity.ambiguity) || placeIdentityDiscoveryIncomplete,
    })
    relevantPlaces = recommendationSelection.places
    // Stored areas of places whose area is replaced by an identity floor or location below.
    const identityAreaOriginals = new Map<string, string | null>()
    // Resolve over every authorized candidate before preserving the existing fact budget.
    relevantPlaces = selectGuestPlaceIdentityContext({
      query: effectiveIdentityQuery,
      places: relevantPlaces,
      identity: placeIdentity,
      limit: factPlaceLimit,
    }).map((place) => {
      const identity = placeIdentity.places.find((candidate) => candidate.id === place.id)
      const knownLocation = [
        ...new Set([identity?.floor, identity?.location].filter(Boolean)),
      ].join(' - ')
      if (!knownLocation) return place
      identityAreaOriginals.set(place.id, place.areaName)
      return { ...place, areaName: knownLocation }
    })
    if (nativeReadSnapshot.reason !== 'SERVER_DISABLED')
      logger.info({
        action: 'guest-chat.native-content-read',
        tenantId: venue.tenantId,
        venueId: input.venueId,
        readPath: nativeRead.path,
        gateReason: nativeReadSnapshot.reason,
        releaseId: nativeReadSnapshot.releaseId,
      })
    const questionKnowledge = await questionKnowledgePromise
    if (venueGuide.mode === 'DIRECTORY')
      relevantKnowledgeEntries = questionKnowledge.map((entry) => ({
        ...entry,
        distance: 1,
      }))
    else if (questionKnowledge.length) {
      // A named record may already be among the retrieved entries; never list a source twice.
      const present = new Set(relevantKnowledgeEntries.map((entry) => entry.id))
      relevantKnowledgeEntries = [
        ...relevantKnowledgeEntries,
        ...questionKnowledge
          .filter((entry) => !present.has(entry.id))
          .map((entry) => ({ ...entry, distance: 1 })),
      ]
    }
    retrievalMs = elapsedMilliseconds(retrievalStartedAt)

    let featuredPlace: {
      name: string
      blurb: string
    } | null = null

    if (
      venue.aiFeaturedPlaceId &&
      venue.aiFeaturedPlaceId !== rejectedNativeEntryPlaceId &&
      (!recommendationSelection.recommendationOnly ||
        relevantPlaces.some((place) => place.id === venue.aiFeaturedPlaceId))
    ) {
      const matchingPlace = relevantPlaces.find((place) => place.id === venue.aiFeaturedPlaceId)
      const compatibilityFeaturedPlace =
        matchingPlace ??
        (await ctx.db.place.findFirst({
          where: {
            id: venue.aiFeaturedPlaceId,
            venueId: input.venueId,
            tenantId: venue.tenantId,
            isActive: true,
            ...(includeSecondLayer ? {} : { visibility: 'PUBLIC' }),
          },
          select: {
            id: true,
            name: true,
            shortDescription: true,
            longDescription: true,
          },
        }))
      const nativeFeaturedPlace =
        nativeRead.path === 'NATIVE' && compatibilityFeaturedPlace
          ? (nativeReadSnapshot.state?.places.find(
              (place) => place.id === compatibilityFeaturedPlace.id,
            ) ?? null)
          : null
      // A compatibility row is still required to authorize visibility. If the
      // exact native snapshot lacks that authorized ID, omit the optional card
      // instead of mixing read sources.
      const featuredPlaceSource =
        nativeRead.path === 'NATIVE' ? nativeFeaturedPlace : compatibilityFeaturedPlace

      if (featuredPlaceSource) {
        featuredPlace = {
          name: featuredPlaceSource.name,
          blurb:
            featuredPlaceSource.longDescription ??
            featuredPlaceSource.shortDescription ??
            'a featured stop for guests at this venue',
        }
      }
    }

    // 5. Build context — history arrives newest-first, reverse to oldest-first for Claude
    const engagementMode = tenantEngagement?.engagementMode ?? 'STOIC'
    const engagementGatePassed =
      ctx.experienceScope === 'PUBLIC' && rollEngagementGate(engagementMode)
    const selectedEngagementQuestion = engagementGatePassed
      ? selectAuthoredQuestion(engagementQuestions)
      : null
    // Curious mode invites the AI to invent its own question when the gate
    // passed, regardless of whether an authored one was also offered - it's a
    // fallback the AI uses only if the authored one (or none existing) doesn't
    // fit a natural opening this turn.
    const allowAiInventedQuestion = engagementGatePassed && engagementMode === 'CURIOUS'

    const promptAssemblyStartedAt = performance.now()
    // Venue recommendations are OFF unless the venue has an enabled policy. A failure here must
    // never break the guest answer, so it degrades to "no recommendation context".
    let recommendationDecision: Awaited<ReturnType<typeof buildGuestRecommendationDecision>> = null
    if (ctx.experienceScope === 'PUBLIC') {
      try {
        const priorUserMessages = [...historyDesc]
          .sort((left, right) => left.sessionSequence - right.sessionSequence)
          .filter((row) => row.role === 'user')
          .map((row) => row.content)
        // The current message is already persisted in history; evaluate it separately.
        if (priorUserMessages.at(-1) === trimmedInput) priorUserMessages.pop()
        recommendationDecision = await buildGuestRecommendationDecision({
          client: ctx.db,
          tenantId: venue.tenantId,
          venueId: venue.id,
          venueName: venue.name,
          sessionId: session.id,
          message: trimmedInput,
          priorUserMessages,
        })
      } catch {
        logger.warn({
          action: 'venue-recommendation-unavailable',
          venueId: venue.id,
        })
      }
    }
    const recommendationContext = recommendationDecision
      ? renderRecommendationPromptBlock(recommendationDecision, venue.name)
      : undefined
    // Published universal content is materialized into the scoped knowledge search index.
    // Avoid injecting every module into the prompt; only query-relevant projections belong here.
    const publishedUniversalContent: EffectivePublishedUniversalContent[] = []
    const customPersonality = CustomPersonalityBoundsSchema.safeParse({
      warmth: (venue.customWarmth ?? -1) / 100,
      brevity: (venue.customBrevity ?? -1) / 100,
      energy: (venue.customEnergy ?? -1) / 100,
      formality: (venue.customFormality ?? -1) / 100,
      ...(venue.customInstruction ? { customInstruction: venue.customInstruction } : {}),
    })
    // Latest STORED observations only: guest turns never call a live-data provider. A read failure
    // degrades to "no live facts", so the guide cannot state a value it could not verify. Each
    // reader degrades on its own: a source-connection failure must not drop live-data notices.
    const guestActionStatePromise = loadGuestActionState(ctx.db, venue, ctx.experienceScope)
    const liveDataPrompt = await Promise.all([
      loadGuestLiveDataContext(ctx.db, {
        tenantId: venue.tenantId,
        venueId: venue.id,
      })
        .then((result) => result.prompt)
        .catch(() => {
          logger.warn({
            action: 'guest-live-data-unavailable',
            venueId: venue.id,
          })
          return ''
        }),
      loadGuestSourceConnections(ctx.db, {
        tenantId: venue.tenantId,
        venueId: venue.id,
        query: trimmedInput,
      }).catch(() => {
        logger.warn({
          action: 'guest-source-connections-unavailable',
          venueId: venue.id,
        })
        return ''
      }),
    ]).then((results) => results.filter(Boolean).join('\n\n'))
    const guestActionState = await guestActionStatePromise
    const guestActionSettings = guestActionState?.settings ?? NO_GUEST_ACTIONS
    let guestActions: GuestActionDefinition[] = []
    let guestActionPrompt: string | null = null
    if (guestActionState && guestActionsAllowed(guestActionSettings)) {
      const candidates = activeGuestActions(guestActionState.stored, new Date())
      const placeIds = [
        ...new Set(candidates.flatMap((action) => (action.placeId ? [action.placeId] : []))),
      ]
      try {
        // An action tied to a hidden or retired place is never offered to guests.
        const visiblePlaces = placeIds.length
          ? await ctx.db.place.findMany({
              where: {
                tenantId: venue.tenantId,
                venueId: venue.id,
                id: { in: placeIds },
                isActive: true,
                visibility: 'PUBLIC',
              },
              select: { id: true, name: true },
            })
          : []
        const placeNames = new Map(visiblePlaces.map((place) => [place.id, place.name]))
        guestActions = candidates.filter(
          (action) => action.placeId === null || placeNames.has(action.placeId),
        )
        guestActionPrompt = renderGuestActionPrompt({
          actions: guestActions,
          settings: guestActionSettings,
          placeNames,
        })
      } catch {
        logger.warn({ action: 'guest-actions-unavailable', venueId: venue.id })
        guestActions = []
      }
    }
    let generalWebProjection: ReturnType<typeof projectGuestGeneralWebContext> | null = null
    let updatedGuideRecordCount = 0
    // Evidence assembly runs once per turn over authorized records only: the directory, this
    // turn's retrieval and the reloaded carried records. The freshest version of each wins.
    const answerShape = evidenceAssemblyEnabled
      ? guestAnswerShape(trimmedInput, input.responseIntent)
      : null
    let evidenceAssembly: GuestEvidenceAssembly | null = null
    if (evidenceAssemblyEnabled && answerShape) {
      try {
        const byRef = new Map<string, GuestEvidenceRecord>()
        const offer = (record: GuestEvidenceRecord, replace: boolean) => {
          const existing = byRef.get(record.ref)
          // A retrieved knowledge body can be a bounded excerpt; only a newer version replaces
          // the directory's full body.
          if (
            !existing ||
            replace ||
            (record.version !== null &&
              existing.version !== null &&
              record.ref.startsWith('knowledge:') &&
              Date.parse(record.version) > Date.parse(existing.version))
          )
            byRef.set(record.ref, record)
        }
        for (const place of guestDirectory.places) offer(guestEvidenceRecordFromPlace(place), false)
        for (const entry of guestDirectory.knowledge)
          offer(guestEvidenceRecordFromKnowledge(entry), false)
        for (const place of relevantPlaces)
          offer(
            guestEvidenceRecordFromPlace(
              identityAreaOriginals.has(place.id)
                ? { ...place, areaName: identityAreaOriginals.get(place.id) ?? null }
                : place,
            ),
            false,
          )
        for (const entry of relevantKnowledgeEntries)
          offer(
            guestEvidenceRecordFromKnowledge({
              ...entry,
              updatedAt: (entry as { updatedAt?: Date | null }).updatedAt ?? null,
            }),
            false,
          )
        for (const record of reloadedEvidenceRecords) offer(record, true)
        const visitorMessages = [...historyDesc]
          .sort((left, right) => left.sessionSequence - right.sessionSequence)
          .filter((row) => row.role === 'user')
          .map((row) => row.content)
        if (visitorMessages.at(-1) !== trimmedInput) visitorMessages.push(trimmedInput)
        evidenceAssembly = assembleGuestEvidence({
          clock: {
            now: operationalNow,
            timeZone: parseChatAppearance(venue.chatAppearance).timeZone,
            hasActiveOperationalUpdates: activeUpdates.length > 0,
          },
          question: trimmedInput,
          visitorMessages,
          shape: answerShape,
          records: [...byRef.values()],
          retrievedRefs: [
            ...relevantKnowledgeEntries.map((entry) => `knowledge:${entry.id}`),
            ...relevantPlaces.map((place) => `place:${place.id}`),
          ],
          previous: carriedEvidenceState,
          unavailableRefs: unavailableEvidenceRefs,
          coverage: {
            mode: venueGuide.mode,
            incomplete: guestDirectory.incomplete,
            retrievalPartial: retrievalTrace?.partialCoverage ?? false,
            loadFailed: guideLoadStatus !== 'READY',
          },
          escape: escapeUntrustedPromptData,
        })
        logger.info({
          action: 'guest-chat.evidence-assembly',
          tenantId: venue.tenantId,
          venueId: input.venueId,
          ...evidenceAssembly.trace,
        })
      } catch {
        // Assembly is an aid; without it the turn keeps the existing prompt.
        evidenceAssembly = null
        logger.warn({ action: 'guest-evidence-assembly-unavailable', venueId: venue.id })
      }
    }
    const prepareVenuePrompt = (
      promptPlaces = relevantPlaces,
      promptKnowledge = relevantKnowledgeEntries,
    ) => {
      // Retrieval is live while the guide's directory may be up to a minute old.
      // A released entry place compared with a fallback legacy guide would differ every turn.
      const entryPlaceFromOtherSource =
        entryPlace && nativeReadSnapshot.path === 'NATIVE' && directoryRead.path !== 'NATIVE'
      const updatedGuideRecordIds = staleGuestGuideRecordIds({
        guide: venueGuide,
        directory: guestDirectory,
        places: relevantPlaces
          .filter((place) => !(entryPlaceFromOtherSource && place.id === entryPlace.id))
          .map((place) =>
            identityAreaOriginals.has(place.id)
              ? {
                  ...place,
                  areaName: identityAreaOriginals.get(place.id) ?? null,
                }
              : place,
          ),
        knowledgeEntries: relevantKnowledgeEntries,
      })
      updatedGuideRecordCount = updatedGuideRecordIds.size
      return buildVenueSystemPromptParts({
        ...(answerShape
          ? {
              evidenceFocus: {
                rule: [evidenceAssembly?.rule ?? '', guestAnswerShapeRule(answerShape)]
                  .filter(Boolean)
                  .join('\n\n'),
                data: evidenceAssembly?.data ?? '',
              },
            }
          : {}),
        currentDate,
        ...(venueClock.localTime ? { currentLocalTime: venueClock.localTime } : {}),
        beforeOpeningStatusCue:
          guideLoadStatus === 'READY' &&
          !guestDirectory.incomplete &&
          updatedGuideRecordIds.size === 0
            ? guestBeforeOpeningCue({
                question: trimmedInput,
                now: operationalNow,
                timeZone: parseChatAppearance(venue.chatAppearance).timeZone,
                // Evidence mode may carry only a bounded live subset of core policies.
                // A cached hours row outside that subset cannot establish a trusted cue.
                knowledge: evidenceStrategyEnabled ? indexCoreKnowledge : guestDirectory.knowledge,
                activeUpdates,
              })
            : null,
        // Flag-gated (GUEST_CHAT_TODAY_STATUS=on, default off); same trust guards as above.
        ...(todayStatusEnabled &&
        guideLoadStatus === 'READY' &&
        !guestDirectory.incomplete &&
        updatedGuideRecordIds.size === 0
          ? {
              todayStatusCue: guestTodayStatusCue({
                question: trimmedInput,
                now: operationalNow,
                timeZone: parseChatAppearance(venue.chatAppearance).timeZone,
                knowledge: evidenceStrategyEnabled ? indexCoreKnowledge : guestDirectory.knowledge,
                activeUpdates,
                venueName: venue.name,
              }),
            }
          : {}),
        venueGuideRecordIds: updatedGuideRecordIds.size
          ? new Set([...venueGuide.recordIds].filter((id) => !updatedGuideRecordIds.has(id)))
          : venueGuide.recordIds,
        venueGuideUpdatedRecordIds: updatedGuideRecordIds,
        recordDates: recordDatesEnabled,
        ...(statedDatesEnabled ? { statedDates: true } : {}),
        ...(generalWebProjection ? { generalWebContext: generalWebProjection.prompt } : {}),
        ...(liveDataPrompt ? { liveDataContext: liveDataPrompt } : {}),
        venue: {
          ...venue,
          ...(customPersonality.success ? { customPersonality: customPersonality.data } : {}),
        },
        relevantPlaces: promptPlaces,
        ...(input.visitContext ? { visitContext: input.visitContext } : {}),
        authorizedVisitPlaces: recommendationSelection.authorizedVisitPlaces,
        recommendationOnly: recommendationSelection.recommendationOnly,
        placeIdentityAmbiguity: placeIdentity.ambiguity,
        placeIdentityDiscoveryIncomplete,
        adjacentPlaceIdentityRequestedName: acceptedAdjacentIdentityName,
        knowledgeEntries: promptKnowledge,
        activeUpdates,
        publishedUniversalContent,
        ...(recommendationContext ? { recommendationContext } : {}),
        userLat: liveLocation?.lat ?? null,
        userLng: liveLocation?.lng ?? null,
        // DIRECTORY already renders retained current place bodies in the measured typed source
        // lane. The optional featured blurb duplicates an entire description and may retain a
        // dropped source, so omit that body lane. FULL cached-guide behavior is unchanged.
        featuredPlace: venueGuide.mode === 'DIRECTORY' ? null : featuredPlace,
        ...(input.language ? { language: input.language } : {}),
        guideMode,
        responseIntent:
          answerShape?.shape === 'DEEP_DIVE' && input.responseIntent !== 'EXPAND'
            ? 'DEEP_DIVE'
            : guestResponseIntentForMessage(trimmedInput, input.responseIntent),
        heightOrAgeRideQuestion: isGuestHeightOrAgeRideQuestion(trimmedInput),
        ...(selectedEngagementQuestion || allowAiInventedQuestion
          ? {
              engagementQuestion: {
                ...(selectedEngagementQuestion
                  ? {
                      questionType: selectedEngagementQuestion.questionType,
                      prompt: selectedEngagementQuestion.prompt,
                      choiceOptions: selectedEngagementQuestion.choiceOptions,
                    }
                  : {}),
                allowAiInvented: allowAiInventedQuestion,
              },
            }
          : {}),
      })
    }
    let collectionPromptRule = ''
    let collectionCoveragePartial = false
    let dynamicBudgetExcludedKeys: string[] = []
    if (venueGuide.mode === 'DIRECTORY') {
      // Revalidate returned whole bodies can grow after preselection. Admit the current combined
      // arrays using the exact renderer sections before typed source snapshots are retained.
      const admitted = admitGuestDynamicRecords({
        knowledge: relevantKnowledgeEntries,
        places: relevantPlaces,
        priorityKeys: facetCollection
          ? [
              ...facetCollection.selection.governingKeys,
              ...baselinePlaceKeys,
              ...facetCollection.selection.selectedKeys,
            ]
          : [
              ...namedQuestion.knowledge.map((row) => `knowledge:${row.id}`),
              ...namedQuestion.places.map((row) => `place:${row.id}`),
              ...relevantKnowledgeEntries.map((row) => `knowledge:${row.id}`),
              ...relevantPlaces.map((row) => `place:${row.id}`),
            ],
        maxChars: 30_000,
        measure: (knowledge, places) => prepareVenuePrompt(places, knowledge).recordContext,
      })
      relevantKnowledgeEntries = admitted.knowledge
      relevantPlaces = admitted.places
      dynamicBudgetExcludedKeys = admitted.excludedKeys
      if (facetCollection) {
        const after = facetVersionBefore
          ? await guestDirectoryVersion(facetVersionScope).catch(() => null)
          : null
        const currentKnowledgeIds = new Set(guestDirectory.knowledge.map((row) => row.id))
        const currentPlaceIds = new Set(guestDirectory.places.map((row) => row.id))
        const membershipUnchanged =
          loadedDirectory.knowledge.length === guestDirectory.knowledge.length &&
          loadedDirectory.places.length === guestDirectory.places.length &&
          loadedDirectory.knowledge.every((row) => currentKnowledgeIds.has(row.id)) &&
          loadedDirectory.places.every((row) => currentPlaceIds.has(row.id))
        const fresh = Boolean(
          facetVersionBefore &&
          after === facetVersionBefore &&
          membershipUnchanged &&
          guestDirectory.searchVersion?.endsWith(`:${facetVersionBefore}`) &&
          !guestDirectory.incomplete,
        )
        const finalKeys = new Set([
          ...venueGuide.recordIds,
          ...prepareVenuePrompt().recordContext.fullBodyKeys,
        ])
        const coverage = facetCoverage({
          selection: facetCollection.selection,
          finalPromptKeys: finalKeys,
          freshCompleteAuthorizedIndex: fresh,
          hydrationVersionConsistent: fresh,
        })
        collectionCoveragePartial = !coverage.complete
        collectionPromptRule = [
          coverage.promptRule,
          ...recognizedStatementCountLines({
            records: facetCollection.index,
            freshCompleteAuthorizedIndex: fresh,
            hydrationVersionConsistent: fresh,
          }),
        ].join('\n')
      }
    }
    let structuredQuery: GuestChatQueryExperiment | null = null
    let directQuery: GuestDirectChatQuery | null = null
    let deterministicAnswerCompleted = false
    let structuredPlannerInvocationId: string | null = null
    let structuredPlannerServiceTier: LocalLunaTierReceipt | undefined
    let structuredQueryFence: (() => Promise<void>) | null = null
    const preparePrompt = () =>
      guestQueryTiming('prompt.assembly', () => {
        const parts = prepareVenuePrompt()
        return {
          ...parts,
          dynamicPart: [
            parts.dynamicPart,
            structuredQuery?.prompt ?? collectionPromptRule,
            guestActionPrompt,
          ]
            .filter(Boolean)
            .join('\n\n'),
        }
      })
    let { staticPart, dynamicPart } = preparePrompt()
    const captureEvidence = () =>
      captureGuestEvidencePacket({
        staticPart,
        directoryPrompt,
        dynamicPart,
        mode: venueGuide.mode,
        loadStatus: guideLoadStatus,
        incomplete: guestDirectory.incomplete,
        rendererTruncated: venueGuide.rendererTruncated,
        updatedRecordCount: updatedGuideRecordCount,
        retrievedCoveragePartial:
          (retrievalTrace?.partialCoverage ?? false) ||
          dynamicBudgetExcludedKeys.length > 0 ||
          collectionCoveragePartial ||
          Boolean(structuredQuery?.partial) ||
          Boolean(facetCollection && !facetCollection.selection.selectionComplete),
      })
    let generationEvidence: ReturnType<typeof captureEvidence> | null = null
    let responseGenerationDispatched = false
    let preflightEvidence: ReturnType<typeof buildGuestAnswerEvidenceBundle> | null = null
    const history = projectGuestModelHistory(
      mergeGuestConversationEntries({
        textRows: historyDesc,
        voiceRows: voiceHistoryDesc,
        limit: HISTORY_LIMIT,
      }),
    )
    promptAssemblyMs = elapsedMilliseconds(promptAssemblyStartedAt)

    // 6. Call the AI gateway. Provider failure remains fail-open for the guest,
    //    while every attempt is recorded best-effort for cost and reliability evidence.
    let noticeExecution = { supplied: 0 }
    let assistantResponse: string
    let engagementAskedThisTurn = false
    let recommendationShownInResponse = false
    let recommendationDisclosureAppended = false
    let guestActionPlacements: GuestActionPlacement[] = []
    let fallbackFailureCode: GuestChatFallbackCode | null = null
    let fallbackWasRouteExhaustion = false
    let generationRouteConfigurationVersion: string | undefined
    let generationRuntime: Omit<GuestTurnRuntime, 'tools' | 'sourceIds'> | null = null
    const modelStartedAt = performance.now()
    const activeStreamSink = chatStreamSink.getStore()
    const streamProjection = activeStreamSink
      ? createGuestStreamingProjection({
          onTextDelta: activeStreamSink.onTextDelta,
        })
      : null
    const chatAccounting = createApiAiUsageRecorder({
      db: ctx.db,
      tenantId: venue.tenantId,
      venueId: input.venueId,
      sessionId: session.id,
      feature: 'guest-chat',
      surface: 'guest-web',
    })
    const buildAnswerEvidence = (
      assistantResponse: string,
      evidence: ReturnType<typeof captureEvidence>,
    ) =>
      buildGuestAnswerEvidenceBundle({
        assistantResponse,
        staticSystemPrompt: evidence.staticPart,
        dynamicSystemPrompt: evidence.dynamicPart,
        ...(generationRouteConfigurationVersion
          ? { routeConfigurationVersion: generationRouteConfigurationVersion }
          : {}),
        sources: [
          ...(generalWebProjection?.evidenceSources ?? []),
          {
            sourceId: `venue:${venue.id}`,
            kind: 'VENUE_PROFILE',
            label: venue.name,
            snapshot: {
              id: venue.id,
              name: venue.name,
              description: venue.description,
              category: venue.category,
              guideNotes: venue.guideNotes,
              aiGuideNotes: venue.aiGuideNotes,
              guideMode,
              guideCoverage,
              contextPacket: evidence.contextPacket,
              ...(structuredPlannerServiceTier
                ? {
                    plannerServiceTier: structuredPlannerServiceTier,
                    plannerInvocationId: structuredPlannerInvocationId,
                  }
                : {}),
              ...(structuredQuery ? { structuredQuery: structuredQuery.summary } : {}),
            },
          },
          ...[
            ...relevantPlaces,
            ...(structuredQuery?.places ?? []).filter(
              (place) => !relevantPlaces.some((row) => row.id === place.id),
            ),
          ].map((place, rank) => ({
            sourceId: `place:${place.id}`,
            kind: 'PLACE' as const,
            label: place.name,
            rank,
            snapshot: place,
          })),
          ...[
            ...relevantKnowledgeEntries,
            ...(structuredQuery?.knowledge ?? []).filter(
              (entry) => !relevantKnowledgeEntries.some((row) => row.id === entry.id),
            ),
          ].map((entry, rank) => ({
            sourceId: `knowledge:${entry.id}`,
            kind: 'KNOWLEDGE' as const,
            label: entry.title,
            rank,
            snapshot: entry,
          })),
          // Records the evidence block added beyond retrieval (directory or reloaded carry).
          ...[...(evidenceAssembly?.rendered ?? []), ...(evidenceAssembly?.supporting ?? [])]
            .filter(
              (record) =>
                !relevantKnowledgeEntries.some((entry) => `knowledge:${entry.id}` === record.ref) &&
                !relevantPlaces.some((place) => `place:${place.id}` === record.ref),
            )
            .slice(0, 10)
            .map((record) => ({
              sourceId: record.ref,
              kind: record.ref.startsWith('place:') ? ('PLACE' as const) : ('KNOWLEDGE' as const),
              label: record.title,
              rank: null,
              snapshot: record,
            })),
          ...activeUpdates.map((update, rank) => ({
            sourceId: `operational-update:${update.id}`,
            kind: 'OPERATIONAL_UPDATE' as const,
            label: update.title,
            rank,
            snapshot: update,
          })),
          ...publishedUniversalContent.map((content, rank) => ({
            sourceId: `published-content:${content.moduleId}:${content.revisionId}`,
            kind: 'PUBLISHED_CONTENT' as const,
            label: `${content.kind} ${content.moduleId}`,
            rank,
            snapshot: content,
          })),
          ...(structuredQuery?.canonicalSources ?? []).map((content, rank) => ({
            sourceId: `published-content:${content.moduleId}:${content.revisionId}`,
            kind: 'PUBLISHED_CONTENT' as const,
            label: `${content.kind} ${content.moduleId}`,
            rank,
            snapshot: content.snapshot,
          })),
        ],
      })
    const buildDirectAnswerEvidence = (candidate: GuestDirectChatQuery) =>
      buildGuestAnswerEvidenceBundle({
        assistantResponse: candidate.answer,
        staticSystemPrompt:
          'LOCAL_DETERMINISTIC: retained rendering receipt; notDispatchedModelPrompt=true. No answer model was called.',
        dynamicSystemPrompt: JSON.stringify({
          ...candidate.summary,
          ...(structuredPlannerServiceTier
            ? { plannerServiceTier: structuredPlannerServiceTier }
            : {}),
          plannerInvocationId: structuredPlannerInvocationId,
          plannerUsageReference: chatAccounting.usageEventIds().at(-1) ?? null,
        }),
        ...(generationRouteConfigurationVersion
          ? { routeConfigurationVersion: generationRouteConfigurationVersion }
          : {}),
        sources: [
          {
            sourceId: `venue:${venue.id}`,
            kind: 'VENUE_PROFILE',
            label: venue.name,
            snapshot: {
              id: venue.id,
              tenantId: venue.tenantId,
              answerMode: 'LOCAL_DETERMINISTIC',
              notDispatchedModelPrompt: true,
              structuredQuery: candidate.summary,
              ...(structuredPlannerServiceTier
                ? { plannerServiceTier: structuredPlannerServiceTier }
                : {}),
              plannerInvocationId: structuredPlannerInvocationId,
              plannerUsageReference: chatAccounting.usageEventIds().at(-1) ?? null,
            },
          },
          ...candidate.places.map((place, rank) => ({
            sourceId: `place:${place.id}`,
            kind: 'PLACE' as const,
            label: place.name,
            rank,
            snapshot: place,
          })),
          ...candidate.knowledge.map((entry, rank) => ({
            sourceId: `knowledge:${entry.id}`,
            kind: 'KNOWLEDGE' as const,
            label: entry.title,
            rank,
            snapshot: entry,
          })),
          ...candidate.canonicalSources.map((content, rank) => ({
            sourceId: `published-content:${content.moduleId}:${content.revisionId}`,
            kind: 'PUBLISHED_CONTENT' as const,
            label: `${content.kind} ${content.moduleId}`,
            rank,
            snapshot: content.snapshot,
          })),
        ],
      })
    let generationDispatched = false
    try {
      const configurationStartedAt = performance.now()
      const configuration = await resolveRuntimeAiWorkloadConfiguration(
        {
          workloadId: 'guest-chat',
          tenantId: venue.tenantId,
          venueId: input.venueId,
        },
        ctx.db,
      )
      configurationMs = elapsedMilliseconds(configurationStartedAt)
      if (
        evidenceConfiguration &&
        JSON.stringify(configuration) !== JSON.stringify(evidenceConfiguration)
      ) {
        throw new AiRoutingError('CAPABILITY_UNAVAILABLE', 'Guest workload configuration changed')
      }
      const route = routeAiCapability({
        capability: 'STANDARD',
        workloadId: 'guest-chat',
        configuration,
        unhealthyProviders,
      })
      generationRouteConfigurationVersion = route.configurationVersion
      const configurationSnapshot = JSON.stringify(configuration)
      const readLocalPlannerProfile = () =>
        localGuestLunaPlannerProfile({
          nodeEnv: process.env.NODE_ENV,
          enabled: process.env.TORCHIKO_LOCAL_STRUCTURED_QUERY,
          experienceScope: ctx.experienceScope,
          nativePath: nativeReadSnapshot.path,
          selected: process.env.TORCHIKO_LOCAL_LUNA_PLANNER_PROFILE,
        })
      const plannerProfile = readLocalPlannerProfile()
      // Recheck on every admission, including after reservation and on retries.
      // The existing route and cumulative budget belong to this exact configuration.
      const assertGenerationAvailable = async () => {
        await assertVenueAiAvailable(ctx.db, {
          tenantId: venue.tenantId,
          venueId: input.venueId,
        })
        const currentConfiguration = await resolveRuntimeAiWorkloadConfiguration(
          {
            workloadId: 'guest-chat',
            tenantId: venue.tenantId,
            venueId: input.venueId,
          },
          ctx.db,
        )
        if (JSON.stringify(currentConfiguration) !== configurationSnapshot) {
          throw new AiRoutingError('CAPABILITY_UNAVAILABLE', 'Guest workload configuration changed')
        }
        if (readLocalPlannerProfile() !== plannerProfile)
          throw new AiRoutingError('CAPABILITY_UNAVAILABLE', 'Guest local planner profile changed')
        await structuredQueryFence?.()
      }
      const webSearchInvocationId = randomUUID()
      const queryPlannerInvocationId = randomUUID()
      structuredPlannerInvocationId = queryPlannerInvocationId
      // Require the underlying durable reservation before a cumulative wrapper
      // can replace a null reservation with its own invocation-local reference.
      const governedBudgetGate: typeof chatAccounting.budgetGate = {
        ...chatAccounting.budgetGate,
        reserve: async (attempt) => {
          const reservation = await chatAccounting.budgetGate.reserve(attempt)
          if (
            (attempt.invocationId === webSearchInvocationId ||
              attempt.invocationId === queryPlannerInvocationId) &&
            !reservation
          )
            throw new Error('Guest subcall requires durable accounting')
          return reservation
        },
      }
      const sharedBudgetGate =
        configuration.requestBudgetCeilingE8Usd === null
          ? governedBudgetGate
          : withAiRequestBudgetCeiling(
              governedBudgetGate,
              BigInt(configuration.requestBudgetCeilingE8Usd),
            )
      if (
        guestQueryChatExperimentEnabled({
          nodeEnv: process.env.NODE_ENV,
          enabled: process.env.TORCHIKO_LOCAL_STRUCTURED_QUERY,
          experienceScope: ctx.experienceScope,
          nativePath: nativeReadSnapshot.path,
        })
      ) {
        // Gate on original admission, never an effective LEGACY projection fallback.
        const readPath = nativeReadSnapshot.path === 'DARK' ? 'DARK' : 'LEGACY'
        const readQuerySource = () =>
          guestQueryTimingAsync('source.load', () =>
            loadGuestQuerySource({
              client: ctx.db,
              scope: {
                tenantId: venue.tenantId,
                venueId: input.venueId,
                includeSecondLayer,
                asOf: new Date(),
              },
              readPath,
            }),
          )
        let querySource: GuestQuerySource | null = null
        try {
          querySource = await readQuerySource()
        } catch {
          logger.info({ action: 'guest-chat.structured-query', status: 'SOURCE_UNAVAILABLE' })
        }
        if (querySource) {
          const candidate = await prepareGuestChatQueryExperiment({
            source: querySource,
            question: trimmedInput,
            directAnswer: process.env.TORCHIKO_LOCAL_DIRECT_QUERY === '1',
            ...(plannerProfile
              ? {
                  validatePlannerOperation: true,
                  getPlannerServiceTier: () => structuredPlannerServiceTier,
                }
              : {}),
            interpret: async ({ system, question, validatePlan }) => {
              const planned = await generateTextForCapability({
                ...(plannerProfile ? { invocationProfile: plannerProfile } : {}),
                ...(validatePlan
                  ? {
                      parseResponse: (text: string) => {
                        validatePlan(text)
                        return text
                      },
                    }
                  : {}),
                route,
                timeoutMs: plannerProfile
                  ? Math.min(configuration.timeoutMs, 20_000)
                  : configuration.timeoutMs,
                maxAttempts: 1,
                maxOutputTokens: Math.min(
                  // High-effort Luna shares its reasoning budget with the structured result.
                  // Explicit local planner experiments keep their frozen 1024-token boundary.
                  !plannerProfile &&
                    route.candidates.some((candidate) =>
                      Object.entries(AI_MODEL_REGISTRY).some(
                        ([key, spec]) =>
                          key === candidate.modelKey &&
                          spec.model === 'gpt-6-luna' &&
                          spec.reasoningEffort === 'high',
                      ),
                    )
                    ? 8_192
                    : 1_024,
                  configuration.maxOutputTokens ?? 8_192,
                  ...route.candidates.map((candidate) => {
                    const registered = Object.entries(AI_MODEL_REGISTRY).find(
                      ([key]) => key === candidate.modelKey,
                    )?.[1]
                    if (!registered)
                      throw new AiRoutingError(
                        'CAPABILITY_UNAVAILABLE',
                        'Guest query planner requires a registered text model',
                      )
                    return registered.maxOutputTokens
                  }),
                ),
                admissionGuard: assertGenerationAvailable,
                budgetGate: sharedBudgetGate,
                system: [{ type: 'text', text: system }],
                messages: [{ role: 'user', content: question }],
                usageSink: chatAccounting.sink,
                invocationId: queryPlannerInvocationId,
                onBeforeFirstDispatch: async () => {
                  if (generationDispatched) return
                  await markGuestChatProviderDispatchedAction({
                    client: ctx.db,
                    operation: { ...turnOperationBase, kind: 'RESPONSE_GENERATION' },
                  })
                  generationDispatched = true
                },
              })
              structuredPlannerServiceTier = planned.serviceTier
              return planned.text
            },
          })
          if (
            candidate.status === 'DIRECT_READY' ||
            (candidate.status === 'READY' &&
              guestQuerySourcesAgree(relevantPlaces, candidate.places) &&
              guestQuerySourcesAgree(relevantKnowledgeEntries, candidate.knowledge))
          ) {
            try {
              if (candidate.status === 'DIRECT_READY') {
                buildDirectAnswerEvidence(candidate)
                directQuery = candidate
              } else {
                structuredQuery = candidate
                ;({ staticPart, dynamicPart } = preparePrompt())
                buildAnswerEvidence('Structured evidence preflight.', captureEvidence())
              }
              structuredQueryFence = async () => {
                const currentNative = await resolveNativeGuestReadSnapshotAction({
                  client: ctx.db,
                  tenantId: venue.tenantId,
                  venueId: input.venueId,
                })
                if (currentNative.path !== readPath)
                  throw new AiRoutingError(
                    'CAPABILITY_UNAVAILABLE',
                    'Guest source admission changed',
                  )
                const currentSource = await readQuerySource()
                if (currentSource.version !== candidate.sourceVersion)
                  throw new AiRoutingError('CAPABILITY_UNAVAILABLE', 'Guest query source changed')
              }
            } catch {
              directQuery = null
              structuredQuery = null
              ;({ staticPart, dynamicPart } = preparePrompt())
              logger.info({
                action: 'guest-chat.structured-query',
                status: 'EVIDENCE_BOUND_FALLBACK',
              })
            }
          }
        }
      }
      // Search is an optional first subcall of this durable generation operation.
      // Once dispatched, uncertain turns retain the existing no-duplicate replay fence.
      if (
        !structuredQuery &&
        !directQuery &&
        isFeatureEnabled('guestGeneralWebFallback') &&
        ctx.experienceScope === 'PUBLIC' &&
        venue.chatShowLinks &&
        !unhealthyProviders.includes('openai')
      ) {
        try {
          const webConfiguration = await resolveGuestGeneralWebConfiguration(
            {
              tenantId: venue.tenantId,
              venueId: venue.id,
              globalEnabled: true,
            },
            ctx.db,
          )
          const decision = decideGuestGeneralWebSearch({
            globalEnabled: true,
            tenantEnabled: webConfiguration !== null,
            providerAvailable: Boolean(process.env.OPENAI_API_KEY),
            localContextSufficient:
              relevantKnowledgeEntries.length > 0 ||
              (queryEmbedding !== null &&
                relevantPlaces.some(
                  (place) =>
                    typeof place.distance === 'number' &&
                    place.distance <= LOW_CONFIDENCE_DISTANCE_THRESHOLD,
                )),
            query: trimmedInput,
          })
          if (webConfiguration && decision.kind === 'SEARCH') {
            const spec = AI_MODEL_REGISTRY[webConfiguration.modelKey]
            // Web search can fill the model context; the ordinary 200k text
            // reservation is insufficient. This verified snapshot has 400k context.
            if (spec.model !== 'gpt-5-mini-2025-08-07')
              throw new Error('Unverified web search model')
            const result = await searchGuestWebWithAccounting({
              request: {
                query: decision.normalizedQuery,
                allowedDomains: webConfiguration.allowedDomains,
                model: spec.model,
                timeoutMs: webConfiguration.timeoutMs,
                maxOutputTokens: webConfiguration.maxOutputTokens,
                maxToolCalls: 1,
                maxResults: 3,
              },
              pricing: {
                model: spec.model,
                version: 'openai-web-search-2026-09-08',
                maximumInputTokens: 400_000,
                inputUnitsPerMillionTokens: 25_000_000n,
                cachedInputUnitsPerMillionTokens: 2_500_000n,
                outputUnitsPerMillionTokens: 200_000_000n,
                toolCallUnits: 1_000_000n,
              },
              invocationId: webSearchInvocationId,
              budgetGate: withAiRequestBudgetCeiling(
                sharedBudgetGate,
                BigInt(webConfiguration.requestBudgetCeilingE8Usd),
              ),
              admissionGuard: assertGenerationAvailable,
              beforeDispatch: async () => {
                const fresh = await resolveGuestGeneralWebConfiguration(
                  {
                    tenantId: venue.tenantId,
                    venueId: venue.id,
                    globalEnabled: isFeatureEnabled('guestGeneralWebFallback'),
                  },
                  ctx.db,
                )
                if (JSON.stringify(fresh) !== JSON.stringify(webConfiguration))
                  throw new Error('Web search permission changed')
                if (!generationDispatched)
                  await markGuestChatProviderDispatchedAction({
                    client: ctx.db,
                    operation: {
                      ...turnOperationBase,
                      kind: 'RESPONSE_GENERATION',
                    },
                  })
                generationDispatched = true
              },
              usageSink: chatAccounting.sink,
            })
            const projected = projectGuestGeneralWebContext({
              result,
              capturedAt: new Date().toISOString(),
              queryHash: createHash('sha256').update(decision.normalizedQuery).digest('hex'),
            })
            if (dynamicPart.length + projected.prompt.length + 2 > 150_000)
              throw new Error('General web context exceeds the retained prompt boundary')
            generalWebProjection = projected
            ;({ staticPart, dynamicPart } = preparePrompt())
          }
        } catch (error) {
          if (error instanceof GuestChatTurnActionError) guestChatTurnError(error)
          logger.warn({
            action: 'guest-general-web-unavailable',
            venueId: venue.id,
          })
        }
      }
      // Best-effort diagnostic: what context this answer was built from, as hashes and counts only.
      try {
        const sha = (value: string) => createHash('sha256').update(value).digest('hex')
        logger.info({
          action: 'guest-chat.context-ready',
          tenantId: venue.tenantId,
          venueId: venue.id,
          turnId: reservation.turnId,
          guideMode: venueGuide.mode,
          guideRendererTruncated: venueGuide.rendererTruncated,
          guideUpdatedRecordCount: updatedGuideRecordCount,
          staticSha256: sha(staticPart),
          guideSha256: sha(directoryPrompt),
          dynamicSha256: sha(dynamicPart),
          historyCount: history.length,
          historySha256: sha(JSON.stringify(history.map((m) => [m.role, m.content]))),
          contentReadPath: nativeRead.path,
          knowledgeInContextCount: relevantKnowledgeEntries.length,
          placesInContextCount: relevantPlaces.length,
          // The trace describes the legacy retrieval; a native read replaces its entries.
          retrievalPath: retrievalTrace?.path ?? null,
          semanticStatus: retrievalTrace?.semanticStatus ?? null,
          questionEvidenceKnowledgeCount: questionKnowledge.length,
          questionEvidencePlaceCount: questionEvidence.trace.addedPlaceIds.length,
          questionEvidenceBudgetExcludedCount: questionEvidence.trace.budgetExcludedIds.length,
          questionPartsUncoveredCount: questionEvidence.trace.uncoveredTerms.length,
          retrievedCount: retrievalTrace?.retrievedSourceIds.length ?? null,
          excludedCount: retrievalTrace?.excludedSourceIds.length ?? null,
          truncatedCount: retrievalTrace?.truncatedSourceIds.length ?? null,
          partialCoverage: retrievalTrace?.partialCoverage ?? null,
          retrievedVersionSetSha256: retrievalTrace
            ? sha(JSON.stringify(retrievalTrace.retrievedSources))
            : null,
        })
      } catch {
        // Diagnostics never affect the answer.
      }
      if (directQuery) {
        // These strings are a labeled local receipt, never a dispatched answer-model prompt.
        preflightEvidence = buildDirectAnswerEvidence(directQuery)
        await assertGenerationAvailable()
        deterministicAnswerCompleted = true
        assistantResponse = directQuery.answer
        await streamProjection?.pushDeterministic(assistantResponse, {
          requestFirstTextMs: elapsedMilliseconds(requestStartedAt),
        })
      } else {
        // The answer check follows every dynamic instruction, after the cache breakpoint, and is
        // part of the captured evidence. The route's primary model and output cap decide it.
        const answerCheckEnabled = isGuestAnswerCheckEnabled(
          guestAnswerCheckMode(),
          route.candidates[0]?.modelKey,
          configuration.maxOutputTokens,
        )
        if (answerCheckEnabled) dynamicPart = appendGuestAnswerCheckInstruction(dynamicPart)
        // Decision-first prose is the streaming alternative to the check; never both at once.
        const answerShapeEnabled =
          !answerCheckEnabled &&
          isGuestAnswerShapeEnabled(guestAnswerShapeMode(), configuration.primaryModelKey)
        if (answerShapeEnabled) {
          dynamicPart = appendGuestAnswerShapeInstruction(dynamicPart)
          logger.info({
            action: 'guest-chat.answer-shape',
            tenantId: venue.tenantId,
            venueId: venue.id,
            turnId: reservation.turnId,
            version: GUEST_ANSWER_SHAPE_VERSION,
          })
        }
        const pushVisibleDelta = streamProjection
          ? (delta: string) =>
              streamProjection.push(delta, {
                providerFirstTextMs: elapsedMilliseconds(modelStartedAt),
                requestFirstTextMs: elapsedMilliseconds(requestStartedAt),
              })
          : null
        const answerCheckGate =
          answerCheckEnabled && pushVisibleDelta
            ? createGuestAnswerCheckStreamGate(pushVisibleDelta)
            : null
        // Markers on retrieved entries alone (no guide, or the guide left them out) are logged too.
        if (
          !directoryPrompt.includes(GUEST_DATED_TITLE_RULE) &&
          dynamicPart.includes(GUEST_DATED_TITLE_RULE)
        )
          logger.info({
            action: 'guest-chat.dated-title-marker',
            tenantId: venue.tenantId,
            venueId: venue.id,
            version: GUEST_DATED_TITLE_RULE_VERSION,
            scope: 'retrieved-entries',
          })
        generationEvidence = captureEvidence()
        // Validate the exact retained text and source snapshots before any answer provider dispatch.
        preflightEvidence = buildAnswerEvidence('Evidence preflight.', generationEvidence)
        const runtimeOptions = guestRuntimeOptionsFor(configuration)
        const result = await generateTextForCapability({
          route,
          ...(runtimeOptions ? { runtimeOptions } : {}),
          timeoutMs: configuration.timeoutMs,
          maxAttempts: configuration.maxAttempts,
          ...(configuration.maxOutputTokens !== null
            ? { maxOutputTokens: configuration.maxOutputTokens }
            : {}),
          admissionGuard: assertGenerationAvailable,
          budgetGate: sharedBudgetGate,
          // Capture and dispatch share exact strings and established cache breakpoints.
          system: generationEvidence.system,
          messages: [
            ...history.map((m: { role: string; content: string }) => ({
              role: m.role as 'user' | 'assistant',
              content: m.content,
            })),
            { role: 'user', content: trimmedInput },
          ],
          usageSink: chatAccounting.sink,
          invocationId: generationInvocationId,
          // Missing checks, invalid decision JSON or unsupported answer grammar fail closed.
          ...(answerCheckEnabled ? { parseResponse: splitGuestAnswerCheck } : {}),
          ...(pushVisibleDelta ? { onTextDelta: answerCheckGate ?? pushVisibleDelta } : {}),
          onBeforeFirstDispatch: async () => {
            if (generationDispatched) {
              responseGenerationDispatched = true
              return
            }
            try {
              await markGuestChatProviderDispatchedAction({
                client: ctx.db,
                operation: { ...turnOperationBase, kind: 'RESPONSE_GENERATION' },
              })
              generationDispatched = true
              responseGenerationDispatched = true
            } catch (error) {
              guestChatTurnError(error)
            }
          },
        })

        generationRuntime = {
          version: 'guest-turn-runtime-v1',
          modelKey: result.route.modelKey,
          provider: result.provider,
          model: result.model,
          fallbackUsed: result.route.fallbackUsed,
          requestedServiceTier: result.runtime?.requestedServiceTier ?? 'standard',
          requestedReasoningEffort: result.runtime?.requestedReasoningEffort ?? null,
          providerServiceTier: result.runtime?.providerServiceTier ?? null,
          settingsRevision: aiWorkloadConfigurationFingerprint(configuration),
        }
        let providerAnswer = result.text
        if (answerCheckEnabled) {
          // The gateway already accepted this exact text through the same pure split.
          const split = splitGuestAnswerCheck(result.text)
          providerAnswer = split.answer
          await answerCheckGate?.complete(result.text)
          logger.info({
            action: 'guest-chat.answer-check',
            tenantId: venue.tenantId,
            venueId: venue.id,
            turnId: reservation.turnId,
            ...summarizeGuestAnswerCheck(split),
          })
        }
        const { cleaned: strippedResponse, markerFound } = stripEngagementMarker(providerAnswer)
        // Brevity belongs in generation guidance. Do not discard later sentences:
        // a restriction or exception may change the meaning of an earlier answer.
        // The model may only name approved action IDs; the server enforces the venue's
        // presentation switches and resolves every destination itself.
        const actionProjection = applyGuestActionMarkers({
          text: guestPlainDashes(strippedResponse).trim(),
          actions: guestActions,
          settings: guestActionSettings,
        })
        assistantResponse = actionProjection.text || 'Here is the official option.'
        guestActionPlacements = actionProjection.text ? actionProjection.placements : []
        if (recommendationDecision) {
          // The venue disclosure is guaranteed server-side whenever the featured item is surfaced.
          const disclosure = enforceRecommendationDisclosure(
            assistantResponse,
            recommendationDecision,
          )
          if (disclosure.disclosureAppended && streamProjection) {
            await streamProjection.push(disclosure.response.slice(assistantResponse.length), {
              providerFirstTextMs: elapsedMilliseconds(modelStartedAt),
              requestFirstTextMs: elapsedMilliseconds(requestStartedAt),
            })
          }
          assistantResponse = disclosure.response
          recommendationShownInResponse = disclosure.shownInResponse
          recommendationDisclosureAppended = disclosure.disclosureAppended
        }
        engagementAskedThisTurn =
          markerFound && (selectedEngagementQuestion !== null || allowAiInventedQuestion)
      }
      // Authored notices are supplied in the evidence focus and the model decides when they are
      // relevant. They are no longer appended server-side: in sealed paired runs the lexical
      // append added redundant or off-topic sentences (often in the wrong language) and almost
      // never a needed one. The receipt records how many notices the evidence supplied.
      if (evidenceAssembly) noticeExecution = { supplied: evidenceAssembly.notices.length }
      await observeGuestChatProviderOperationAction({
        client: ctx.db,
        operation: {
          ...turnOperationBase,
          kind: 'RESPONSE_GENERATION',
          outcomeCode: 'SUCCEEDED',
          usageReference: chatAccounting.usageEventIds().at(-1) ?? null,
        },
      })
    } catch (err) {
      if (err instanceof GuestChatTurnActionError) guestChatTurnError(err)
      if (!generationDispatched) {
        await failGuestChatTurnAction({
          client: ctx.db,
          claim: {
            ...turnOperationBase,
            failureCode:
              isAiAdmissionControlError(err) || err instanceof AiRoutingError
                ? 'AI_UNAVAILABLE'
                : 'PRE_DISPATCH_FAILURE',
          },
        })
        if (isAiAdmissionControlError(err) || err instanceof AiRoutingError) {
          await recordGuestAiFailure('provider-unavailable')
          throw aiUnavailable()
        }
        await recordGuestAiFailure('pre-dispatch-failure')
        throw publicTRPCError({
          code: 'SERVICE_UNAVAILABLE',
          message: 'The guide could not start this message. Please send it again in a moment.',
          publicCode: 'TRANSIENT_FAILURE',
        })
      }
      await observeGuestChatProviderOperationAction({
        client: ctx.db,
        operation: {
          ...turnOperationBase,
          kind: 'RESPONSE_GENERATION',
          outcomeCode: isAiAdmissionControlError(err) ? 'ADMISSION_REJECTED' : 'FAILED_FALLBACK',
          usageReference: chatAccounting.usageEventIds().at(-1) ?? null,
        },
      })
      if (isAiAdmissionControlError(err)) {
        await failGuestChatTurnAction({
          client: ctx.db,
          claim: { ...turnOperationBase, failureCode: 'AI_UNAVAILABLE' },
        })
        await recordGuestAiFailure('provider-unavailable')
        throw aiUnavailable()
      }
      fallbackFailureCode = boundedGuestChatFallbackCode(err)
      fallbackWasRouteExhaustion = err instanceof AiGatewayError
      logger.error({
        action: 'chat.send.ai_failed',
        venueId: input.venueId,
        error: 'Guest chat provider generation failed',
        failureCode: fallbackFailureCode,
        errorName: err instanceof AiGatewayError ? 'AiGatewayError' : 'UnexpectedError',
      })
      assistantResponse = "I'm having trouble right now. Please try again in a moment."
    } finally {
      modelMs = elapsedMilliseconds(modelStartedAt)
    }

    // 7. Commit the entire visible turn and engagement/session transition atomically.
    const persistenceStartedAt = performance.now()
    const answerPlaces = deterministicAnswerCompleted ? directQuery!.places : relevantPlaces
    const answerKnowledge = deterministicAnswerCompleted
      ? directQuery!.knowledge
      : relevantKnowledgeEntries
    let mentionedPlaces = buildGuestPlaceCards({
      assistantResponse,
      locationAware: guideMode === 'location_aware',
      hasLiveLocation,
      places: answerPlaces,
    }).slice(0, NEAREST_PLACES_LIMIT)
    if (venue.chatShowPhotos && mentionedPlaces.length > 0) {
      try {
        const approvedMedia = await readApprovedGuestPlaceMedia({
          reader: ctx.db,
          tenantId: venue.tenantId,
          venueId: venue.id,
          venueSlug: venue.slug,
          placeIds: mentionedPlaces.map((place) => place.id),
          showPhotos: venue.chatShowPhotos,
          showLinks: venue.chatShowLinks,
        })
        mentionedPlaces = mentionedPlaces.map((place) => ({
          ...place,
          ...approvedMedia.get(place.id),
        }))
      } catch {
        // Optional media failure must not lose an already generated, grounded answer.
        logger.warn({
          action: 'guest-place-media-unavailable',
          venueId: venue.id,
        })
      }
    }
    mentionedPlaces = selectDisplayableGuestPlaceCards(
      mentionedPlaces,
      guideMode === 'location_aware',
    )
    const citations = buildGuestCitations({
      assistantResponse,
      candidates: [
        ...answerPlaces.map((place) => ({
          entityId: place.id,
          entityLabel: place.name,
          entityKind: 'place' as const,
          sourceType: place.sourceType,
          sourceName: place.sourceName,
          sourceUrl: place.sourceUrl,
        })),
        ...answerKnowledge.map((entry) => ({
          entityId: entry.id,
          entityLabel: entry.title,
          entityKind: 'knowledge' as const,
          sourceType: entry.sourceType,
          sourceName: entry.sourceName,
          sourceUrl: entry.sourceUrl,
        })),
      ],
    })
    if (generalWebProjection && !fallbackFailureCode)
      citations.push(...generalWebProjection.citations)
    // Source snapshots and system metadata were frozen and validated before the paid call.
    // Only the answer hash depends on completion; it is not part of evidenceSetHash.
    const answerEvidence =
      (responseGenerationDispatched || deterministicAnswerCompleted) && preflightEvidence
        ? {
            ...preflightEvidence,
            answerHash: createHash('sha256').update(assistantResponse).digest('hex'),
          }
        : undefined
    let finalized: Awaited<ReturnType<typeof finalizeGuestChatTurnAction>>
    try {
      finalized = await finalizeGuestChatTurnAction({
        client: ctx.db,
        input: {
          ...turnRequest,
          turnId: reservation.turnId,
          claimId,
          assistantResponse,
          replayMetadata: {
            places: mentionedPlaces,
            citations,
            ...(generationRuntime && !fallbackFailureCode
              ? {
                  runtime: {
                    ...generationRuntime,
                    tools: generalWebProjection
                      ? [
                          {
                            kind: 'general_web' as const,
                            outcome: 'used' as const,
                            provider: 'openai',
                          },
                        ]
                      : [],
                    sourceIds: (evidenceAssembly?.state.refs ?? [])
                      .map((entry) => entry.ref)
                      .slice(0, 24),
                  },
                }
              : {}),
            ...(answerEvidence ? { answerEvidence } : {}),
            ...(evidenceAssembly && evidenceAssemblyMode !== 'off' && !fallbackFailureCode
              ? {
                  evidenceAssembly: guestEvidenceExecution({
                    assembly: evidenceAssembly,
                    mode: evidenceAssemblyMode,
                    noticesSupplied: noticeExecution.supplied,
                  }),
                }
              : {}),
            ...(guestActionPlacements.length && !fallbackFailureCode
              ? { actionPlacements: guestActionPlacements }
              : {}),
            // Record references only; the next turn reauthorizes and reloads them.
            ...(evidenceAssembly && !fallbackFailureCode && evidenceAssembly.state.refs.length
              ? {
                  evidenceState: refineGuestEvidenceStateByAnswer(
                    evidenceAssembly,
                    assistantResponse,
                  ),
                }
              : {}),
            ...(!fallbackFailureCode &&
            !deterministicAnswerCompleted &&
            !placeIdentityDiscoveryIncomplete &&
            placeIdentity.ambiguity &&
            placeIdentity.ambiguity.candidates.length > 0
              ? {
                  pendingPlaceIdentity: {
                    version: 'guest-place-identity-pending-v1' as const,
                    requestedName: placeIdentity.ambiguity.requestedName,
                    candidates: placeIdentity.ambiguity.candidates.map(
                      ({ id, name, floor, location }) => ({
                        id,
                        name,
                        floor,
                        location,
                      }),
                    ),
                  },
                }
              : {}),
          },
          fallbackCode: fallbackFailureCode,
          nextPending: engagementAskedThisTurn
            ? selectedEngagementQuestion
              ? { kind: 'AUTHORED', questionId: selectedEngagementQuestion.id }
              : { kind: 'INVENTED' }
            : { kind: 'NONE' },
        },
      })
    } catch (error) {
      guestChatTurnError(error)
    }
    const userMessageId = finalized.userMessageId
    if (!userMessageId) {
      guestChatTurnError(
        new GuestChatTurnActionError(
          'CONFLICT',
          'Committed chat turn is missing user-message evidence.',
        ),
      )
    }
    persistenceMs = elapsedMilliseconds(persistenceStartedAt)

    if (fallbackFailureCode) {
      await recordGuestAiFailure(
        fallbackWasRouteExhaustion ? 'route-exhausted' : 'provider-failure',
        generationRouteConfigurationVersion,
      )
    }

    const totalMs = elapsedMilliseconds(requestStartedAt)
    const timingMetadata = {
      firstTurn: claimed.turnSequence === 1,
      admissionMs,
      rateLimitMs,
      reservationMs,
      claimMs,
      configurationMs,
      turnSetupMs,
      preEmbeddingMs,
      embeddingMs,
      retrievalMs,
      promptAssemblyMs,
      modelMs,
      persistenceMs,
      totalMs,
      // Which settings produced these timings, so guide.get_speed can compare before and after.
      ...(generationRuntime
        ? {
            settingsRevision: generationRuntime.settingsRevision,
            model: generationRuntime.model,
            requestedServiceTier: generationRuntime.requestedServiceTier,
            requestedReasoningEffort: generationRuntime.requestedReasoningEffort,
          }
        : {}),
      ...(streamProjection?.providerFirstTextMs() !== null &&
      streamProjection?.providerFirstTextMs() !== undefined
        ? { providerFirstTextMs: streamProjection.providerFirstTextMs() }
        : {}),
      ...(streamProjection?.requestFirstTextMs() !== null &&
      streamProjection?.requestFirstTextMs() !== undefined
        ? { requestFirstTextMs: streamProjection.requestFirstTextMs() }
        : {}),
    }

    try {
      await captureConversationLearning({
        tenantId: venue.tenantId,
        venueId: input.venueId,
        sessionId: session.id,
        guestChatTurnId: reservation.turnId,
        userMessageId,
        message: trimmedInput,
        sourceScope: includeSecondLayer ? 'SECOND_LAYER' : 'PUBLIC',
        ...(includeSecondLayer && ctx.session.userId && ctx.session.role
          ? { actor: { id: ctx.session.userId, role: ctx.session.role } }
          : {}),
      })
    } catch {
      // Candidate review must never turn a completed guest answer into a failure.
      logger.warn({
        action: 'conversation-learning.capture-failed',
        tenantId: venue.tenantId,
        venueId: input.venueId,
      })
    }

    // Project only active, already tenant/venue-scoped retrieval results that the
    // current answer names. Location presentation data is admitted only when the
    // guest supplied a usable live position; descriptive cards remain useful in
    // non-location and location-denied experiences.
    // Employee conversations remain distinguishable through VisitorSession.experienceScope,
    // but must not feed visitor analytics, engagement prompts, content-gap rollups, or customer
    // weekly reports until those products have an explicit employee scope.
    if (ctx.experienceScope === 'PUBLIC') {
      if (fallbackFailureCode) {
        try {
          await emitEvent({
            tenantId: venue.tenantId,
            venueId: input.venueId,
            sessionId: session.id,
            userMessageId,
            eventType: 'message.fallback',
            metadata: {
              failureStage: 'generation',
              failureCode: fallbackFailureCode,
              ...timingMetadata,
            },
          })
        } catch {
          // Reliability analytics are best-effort and must not break guest chat.
        }
      }

      try {
        await emitEvent({
          tenantId: venue.tenantId,
          venueId: input.venueId,
          sessionId: session.id,
          userMessageId,
          eventType: 'message.sent',
          metadata: {
            messageLength: trimmedInput.length,
          },
        })
      } catch {
        // Interaction analytics are best-effort and must not break guest chat.
      }

      try {
        await emitEvent({
          tenantId: venue.tenantId,
          venueId: input.venueId,
          sessionId: session.id,
          userMessageId,
          eventType: 'message.received',
          metadata: {
            responseLength: assistantResponse.length,
            placesReturned: mentionedPlaces.length,
            fallback: fallbackFailureCode !== null,
            retrievalMode: queryEmbedding
              ? hasLiveLocation
                ? 'semantic'
                : 'semantic-without-live-location'
              : hasLiveLocation
                ? 'geo'
                : rankingLocation
                  ? 'default-center-without-live-location'
                  : 'importance-without-location',
            ...(fallbackFailureCode ? { failureCode: fallbackFailureCode } : {}),
            ...timingMetadata,
          },
        })
      } catch {
        // Response analytics are best-effort and must not break guest chat.
      }

      // Server-only recommendation ledger, written after the turn committed. `candidate` means an
      // eligible item existed; `shown` means the answer actually surfaced the featured item.
      if (recommendationDecision && !fallbackFailureCode) {
        const decision = recommendationDecision
        const ledger: Array<{
          eventType: 'recommendation.candidate' | 'recommendation.shown' | 'recommendation.declined'
          metadata: Record<string, unknown>
        }> = []
        if (
          decision.mode !== 'direct' &&
          decision.intent === 'refreshment' &&
          decision.candidateIds.length > 0
        ) {
          ledger.push({
            eventType: 'recommendation.candidate',
            metadata: {
              policyId: decision.policyId,
              policyVersion: decision.policyVersion,
              candidateItemIds: decision.candidateIds,
              featuredItemId: decision.shown?.itemId ?? null,
              noShowReason: decision.noShowReason,
            },
          })
        }
        if (recommendationShownInResponse && decision.shown) {
          ledger.push({
            eventType: 'recommendation.shown',
            metadata: {
              itemId: decision.shown.itemId,
              itemVersion: decision.shown.itemVersion,
              policyId: decision.policyId,
              policyVersion: decision.policyVersion,
              candidateCount: decision.candidateIds.length,
              candidateItemIds: decision.candidateIds,
              tieBreakDecided: decision.tieBreakDecided,
              disclosureAppended: recommendationDisclosureAppended,
            },
          })
        }
        if (decision.declinedNow) {
          ledger.push({
            eventType: 'recommendation.declined',
            metadata: {
              policyId: decision.policyId,
              policyVersion: decision.policyVersion,
            },
          })
        }
        for (const entry of ledger) {
          try {
            await emitEvent({
              tenantId: venue.tenantId,
              venueId: input.venueId,
              sessionId: session.id,
              userMessageId,
              eventType: entry.eventType,
              metadata: entry.metadata,
            })
          } catch {
            // Recommendation analytics are best-effort and must not break guest chat.
          }
        }
      }

      if (selectedEngagementQuestion || allowAiInventedQuestion) {
        try {
          await emitEvent({
            tenantId: venue.tenantId,
            venueId: input.venueId,
            sessionId: session.id,
            eventType: 'engagement_question.asked',
            metadata: {
              engagementQuestionId: selectedEngagementQuestion?.id ?? null,
              intensity: selectedEngagementQuestion?.intensity ?? null,
              aiInventionAllowed: allowAiInventedQuestion,
              mode: engagementMode,
            },
          })
        } catch {
          // Engagement analytics are best-effort and must not break guest chat.
        }
      }

      // Backend-only low-confidence detection (decision E). Invisible to the guest —
      // the reply above already projected confidence; this only feeds content-gap
      // analytics. No extra model call: reuse the retrieval distance, or fall back to
      // a zero-token reply heuristic when the geo path ran (no semantic score).
      const retrievalDistances = [
        relevantPlaces[0]?.distance,
        relevantKnowledgeEntries[0]?.distance,
      ].filter((distance): distance is number => typeof distance === 'number')
      const topDistance = queryEmbedding
        ? retrievalDistances.length > 0
          ? Math.min(...retrievalDistances)
          : null
        : null
      const isLowConfidence =
        NO_INFO_REPLY_PATTERN.test(assistantResponse) ||
        (queryEmbedding !== null &&
          (topDistance === null || topDistance > LOW_CONFIDENCE_DISTANCE_THRESHOLD))

      if (isLowConfidence) {
        try {
          await emitEvent({
            tenantId: venue.tenantId,
            venueId: input.venueId,
            sessionId: session.id,
            userMessageId,
            eventType: 'message.low_confidence',
            metadata: {
              questionLength: trimmedInput.length,
              score: topDistance,
            },
          })
        } catch {
          // Low-confidence analytics are best-effort and must not break guest chat.
        }

        try {
          await recordConversationInsightSignals({
            client: ctx.db,
            signals: [
              {
                tenantId: venue.tenantId,
                venueId: input.venueId,
                sessionId: session.id,
                guestChatTurnId: reservation.turnId,
                category: 'LOW_CONFIDENCE_ANSWER',
                confidence: topDistance === null ? 0.7 : Math.min(1, Math.max(0, topDistance)),
                severity: 'LOW',
                summary:
                  'The guest answer was generated without sufficiently strong trusted retrieval evidence.',
                suggestedAction:
                  'Review the source conversation and determine whether venue knowledge needs improvement.',
                evidenceMessageIds: [userMessageId],
                capability: 'CLASSIFICATION',
                provider: 'pathfinder',
                model: 'retrieval-confidence-rules',
                analyzerVersion: 'guest-turn-signals-v1',
              },
              {
                tenantId: venue.tenantId,
                venueId: input.venueId,
                sessionId: session.id,
                guestChatTurnId: reservation.turnId,
                category: 'KNOWLEDGE_GAP',
                confidence: topDistance === null ? 0.65 : Math.min(1, Math.max(0, topDistance)),
                severity: 'MEDIUM',
                summary:
                  'This conversation may identify missing or hard-to-retrieve public venue knowledge.',
                suggestedAction:
                  'Verify the visitor question against canonical public knowledge before proposing an update.',
                evidenceMessageIds: [userMessageId],
                capability: 'CLASSIFICATION',
                provider: 'pathfinder',
                model: 'retrieval-confidence-rules',
                analyzerVersion: 'guest-turn-signals-v1',
              },
            ],
          })
          await publishOperationalEvent({
            client: ctx.db,
            event: {
              tenantId: venue.tenantId,
              venueId: input.venueId,
              eventType: 'knowledge.gap.detected',
              sourceSubsystem: 'conversation-intelligence',
              severity: 'WARNING',
              title: 'Possible visitor knowledge gap',
              summary: 'A public answer lacked sufficiently strong trusted retrieval evidence.',
              actionRequired: true,
              linkedObjectType: 'guest-chat-turn',
              linkedObjectId: reservation.turnId,
              recommendedAction:
                'Review the source conversation before proposing a canonical knowledge change.',
              deduplicationKey: `knowledge-gap:${reservation.turnId}`,
            },
          })
        } catch {
          // Conversation intelligence is post-response evidence and cannot fail a guest turn.
        }
      }
    }

    const visibleCitations = selectGuestVisibleCitations({
      visitorMessage: trimmedInput,
      citations: finalized.citations,
    })
    const responseBlocks =
      guestActionResponseBlocks(guestActionState, {
        ...finalized,
        citations: visibleCitations,
      }) ?? guestCitationBlocks(visibleCitations)
    return {
      response: finalized.response,
      replyKind: finalized.replyKind,
      assistantMessageId: finalized.assistantMessageId,
      sessionId: finalized.sessionId,
      places: finalized.places,
      citations: visibleCitations?.citations ?? [],
      ...(responseBlocks ? { blocks: responseBlocks } : {}),
      replayed: finalized.replayed,
      providerFirstTextMs: streamProjection?.providerFirstTextMs() ?? null,
      requestFirstTextMs: streamProjection?.requestFirstTextMs() ?? null,
    }
  }),

  /**
   * Load the message history for an existing session by anonymous token.
   * Returns messages oldest-first. Returns an empty array if no session exists
   * yet — the chat page treats that as a fresh conversation.
   */
  history: publicProcedure.input(ChatHistoryInput).query(async ({ ctx, input }) => {
    const deniedLimit = await checkRateLimitsOrdered([
      {
        key: 'ratelimit:chat-history:ingress:global',
        maxRequests: HISTORY_GLOBAL_LIMIT,
        windowSeconds: 60,
      },
      {
        key: `ratelimit:chat-history:venue:${input.venueId}`,
        maxRequests: HISTORY_VENUE_LIMIT,
        windowSeconds: 60,
      },
      {
        key: `ratelimit:chat-history:session:${input.venueId}:${input.anonymousToken}`,
        maxRequests: HISTORY_SESSION_LIMIT,
        windowSeconds: 60,
      },
    ])
    if (deniedLimit !== 0) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many history requests.',
      })
    }

    // Resolve venue ownership before consulting the caller's retired token. The
    // disposition guard must run before any current-session lookup or replay read.
    const [venue] = await ctx.db.$queryRaw<
      {
        venueId: string
        tenantId: string
        isActive: boolean
        secondLayerEnabled: boolean
        secondLayerAccessKey: string | null
      }[]
    >`
        SELECT venues.id AS "venueId",
               venues.tenant_id AS "tenantId",
               venues.is_active AS "isActive"
               ,venues.second_layer_enabled AS "secondLayerEnabled"
               ,venues.second_layer_access_key AS "secondLayerAccessKey"
        FROM venues
        WHERE venues.id = ${input.venueId}
        LIMIT 1
      `

    if (!venue) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue not found' })
    if (!venue.isActive) throw venueUnavailable()
    const experienceScope = authorizeChatExperience(venue, ctx.session, input.secondLayerKey)

    if (
      await isGuestConversationDisposed(
        {
          tenantId: venue.tenantId,
          venueId: venue.venueId,
          anonymousToken: input.anonymousToken,
        },
        ctx.db,
      )
    ) {
      throw conversationDisposed()
    }

    const session = await ctx.db.visitorSession.findFirst({
      where: {
        tenantId: venue.tenantId,
        venueId: venue.venueId,
        anonymousToken: input.anonymousToken,
        dispositionOperationId: null,
      },
      select: { id: true, experienceScope: true },
    })

    // No session yet — fresh visitor, return empty history.
    if (!session) {
      return { messages: [] }
    }
    if ((session.experienceScope ?? 'PUBLIC') !== experienceScope) {
      return { messages: [] }
    }

    const requestedTurn = input.operationId
      ? await ctx.db.guestChatTurn.findFirst({
          where: {
            requestId: input.operationId,
            sessionId: session.id,
            tenantId: venue.tenantId,
            venueId: venue.venueId,
            session: { dispositionOperationId: null },
          },
          select: { requestId: true, status: true },
        })
      : null

    const [rows, voiceRows] = await Promise.all([
      ctx.db.message.findMany({
        where: {
          sessionId: session.id,
          tenantId: venue.tenantId,
          session: { dispositionOperationId: null },
        },
        orderBy: [{ sessionSequence: 'desc' }, { id: 'desc' }],
        take: HISTORY_LOAD_LIMIT,
        select: {
          id: true,
          role: true,
          content: true,
          createdAt: true,
          sessionSequence: true,
          guestChatTurn: {
            select: { replayMetadata: true, fallbackCode: true },
          },
        },
      }),
      ctx.db.voiceTranscriptSegment.findMany({
        where: {
          tenantId: venue.tenantId,
          venueId: venue.venueId,
          voiceSession: {
            visitorSessionId: session.id,
            tenantId: venue.tenantId,
            venueId: venue.venueId,
            visitorSession: { dispositionOperationId: null },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: HISTORY_LOAD_LIMIT,
        select: {
          id: true,
          voiceSessionId: true,
          providerEventId: true,
          sequence: true,
          speaker: true,
          text: true,
          createdAt: true,
        },
      }),
    ])

    const historyEntries = mergeGuestConversationEntries({
      textRows: rows,
      voiceRows,
      limit: HISTORY_LOAD_LIMIT,
    })
    const historyActionState = rows.some(
      (row) =>
        row.role === 'assistant' &&
        GuestChatReplayMetadata.safeParse(row.guestChatTurn?.replayMetadata).data?.actionPlacements
          ?.length,
    )
      ? await loadGuestActionState(
          ctx.db,
          { id: venue.venueId, tenantId: venue.tenantId },
          experienceScope,
        )
      : null

    // Citation visibility depends on what the visitor asked in the turn being replayed.
    let lastVisitorText = ''
    return {
      ...(input.operationId
        ? {
            turn: requestedTurn
              ? {
                  operationId: requestedTurn.requestId,
                  status: requestedTurn.status,
                }
              : null,
          }
        : {}),
      messages: historyEntries.map((entry) => {
        if (entry.kind === 'voice') {
          if (entry.row.speaker === 'VISITOR') lastVisitorText = entry.row.text
          return {
            id: `voice:${entry.row.voiceSessionId}:${entry.row.providerEventId}`,
            role: entry.row.speaker === 'VISITOR' ? ('user' as const) : ('assistant' as const),
            content: entry.interrupted
              ? entry.row.text.slice(INTERRUPTED_VOICE_PREFIX.length)
              : entry.row.text,
            voiceDelivery: entry.interrupted ? ('INTERRUPTED' as const) : ('CAPTURED' as const),
          }
        }
        if (entry.row.role === 'user') lastVisitorText = entry.row.content
        const replay =
          entry.row.role === 'assistant'
            ? GuestChatReplayMetadata.safeParse(entry.row.guestChatTurn?.replayMetadata)
            : null
        return {
          id: entry.row.id,
          role: entry.row.role as 'user' | 'assistant',
          content: entry.row.content,
          ...(entry.row.role === 'assistant'
            ? {
                replyKind: guestReplyKindFromFallbackCode(entry.row.guestChatTurn?.fallbackCode),
              }
            : {}),
          ...(replay?.success && replay.data.places.length ? { places: replay.data.places } : {}),
          ...(() => {
            if (!replay?.success) return {}
            const visibleCitations = selectGuestVisibleCitations({
              visitorMessage: lastVisitorText,
              citations: replay.data.citations,
            })
            // Offered actions are re-resolved now: a since-disabled action shows as plain text.
            const blocks =
              guestActionResponseBlocks(historyActionState, {
                response: entry.row.content,
                places: replay.data.places,
                citations: visibleCitations,
                ...(replay.data.actionPlacements
                  ? { actionPlacements: replay.data.actionPlacements }
                  : {}),
              }) ?? guestCitationBlocks(visibleCitations)
            return blocks ? { blocks } : {}
          })(),
        }
      }),
    }
  }),
})

export type ChatSendResult = Awaited<
  ReturnType<ReturnType<typeof chatReadRouter.createCaller>['send']>
>
export type ChatStreamEvent =
  | {
      type: 'delta'
      delta: string
      providerFirstTextMs: number | null
      requestFirstTextMs: number
    }
  | { type: 'complete'; result: ChatSendResult }

export async function* streamChatTurn(
  ctx: TRPCContext,
  input: Parameters<ReturnType<typeof chatReadRouter.createCaller>['send']>[0],
): AsyncGenerator<ChatStreamEvent, void, void> {
  const queue = new AsyncPushQueue<ChatStreamEvent>()
  void chatStreamSink
    .run(
      {
        onTextDelta: (delta, timings) => {
          queue.push({ type: 'delta', delta, ...timings })
        },
      },
      () => chatReadRouter.createCaller(ctx).send(input),
    )
    .then(
      (result) => {
        queue.push({ type: 'complete', result })
        queue.close()
      },
      (error: unknown) => queue.fail(error),
    )

  yield* queue.iterate()
}

export const chatRouter = mergeRouters(chatSessionRouter, chatReadRouter)
