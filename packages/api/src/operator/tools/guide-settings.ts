import { aiWorkloadConfigurationFingerprint, guestModelFamilyForKey } from '@pathfinder/ai'
import { OPERATOR_GUEST_MODEL_KEYS, OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'
import {
  getVenueBotConfigurationAction,
  guestChatDeploymentDefaultModelKey,
  GuestChatReplayMetadata,
} from '@pathfinder/db'

import { resolveGuestKnowledgePolicy } from '../../lib/guest-knowledge-policy'
import { assertVenueInGrant, OperatorNotFoundError } from '../grants'
import {
  GUEST_CHAT_WORKLOAD,
  GUEST_MODEL_CHOICES,
  guestModelAvailable,
  liveOverrideValues,
  readGuestModelState,
  readGuideLayerOverride,
} from '../guest-model'
import type { OperatorReadTool } from '../registry'

type Source =
  | 'TORCHIKO_DEFAULT'
  | 'DEPLOYMENT_DEFAULT'
  | 'PLATFORM_OVERRIDE'
  | 'CLIENT_DEFAULT'
  | 'VENUE'
  | 'MODEL_DEFAULT'
  | 'VENUE_BOT_CONFIGURATION'
  | 'TENANT_FEATURE_FLAG'
  | 'NOT_CONFIGURED'

const SOURCE_DETAIL: Record<Source, string> = {
  TORCHIKO_DEFAULT: 'Torchiko default for every guide.',
  DEPLOYMENT_DEFAULT: 'Torchiko default for this deployment (GUEST_CHAT_DEFAULT_MODEL_KEY).',
  PLATFORM_OVERRIDE: 'Set as the Torchiko default for every venue (scope all_venues).',
  CLIENT_DEFAULT: 'Set for every venue of this client; a venue setting would replace it here.',
  VENUE: 'Set on this venue only. guide.propose_reset makes it inherit again.',
  MODEL_DEFAULT: 'Comes with the selected model; changing the model changes it unless set.',
  VENUE_BOT_CONFIGURATION: "Part of this venue's guide voice settings.",
  TENANT_FEATURE_FLAG: 'Controlled by a release flag; not changeable per venue here.',
  NOT_CONFIGURED: 'Off. Nothing is configured.',
}

function modelSource(level: string, deploymentDefault: boolean): Source {
  switch (level) {
    case 'VENUE':
      return 'VENUE'
    case 'CLIENT':
      return 'CLIENT_DEFAULT'
    case 'WORKLOAD':
      return 'PLATFORM_OVERRIDE'
    default:
      return deploymentDefault ? 'DEPLOYMENT_DEFAULT' : 'TORCHIKO_DEFAULT'
  }
}

type LayerValues = ReturnType<typeof liveOverrideValues>
type Layers = Readonly<{ venue: LayerValues; client: LayerValues; allVenues: LayerValues }>

/** Tier/effort carry the model's own value unless some layer set them explicitly. */
function runtimeSource(
  field: 'serviceTier' | 'reasoningEffort',
  level: string,
  layers: Layers,
  deploymentDefault: boolean,
): Source {
  const explicit =
    (level === 'VENUE' && layers.venue[field] !== undefined) ||
    (level === 'CLIENT' && layers.client[field] !== undefined) ||
    (level === 'WORKLOAD' && layers.allVenues[field] !== undefined)
  return explicit ? modelSource(level, deploymentDefault) : 'MODEL_DEFAULT'
}

type LayerText = {
  venueValue: string | null
  clientValue: string | null
  allVenuesValue: string | null
}
const NO_LAYERS: LayerText = { venueValue: null, clientValue: null, allVenuesValue: null }

function layerText(layers: Layers, read: (values: LayerValues) => string | undefined): LayerText {
  return {
    venueValue: read(layers.venue) ?? null,
    clientValue: read(layers.client) ?? null,
    allVenuesValue: read(layers.allVenues) ?? null,
  }
}

const onOff = (tier: string | undefined) =>
  tier === undefined ? undefined : tier === 'fast' ? 'on' : 'off'

function setting(
  key: string,
  label: string,
  value: string,
  source: Source,
  options: { allowed?: readonly string[]; changeWith?: string; layers?: LayerText } = {},
) {
  return {
    key,
    label,
    value,
    source,
    sourceDetail: SOURCE_DETAIL[source],
    allowed: [...(options.allowed ?? [])],
    changeWith: options.changeWith ?? 'guide.propose_settings',
    ...(options.layers ?? NO_LAYERS),
  }
}

const guideGetSettings: OperatorReadTool = {
  name: 'guide.get_settings',
  capability: 'venues:read',
  async handler(raw, context) {
    const input = OPERATOR_MCP_INPUTS['guide.get_settings'].parse(raw)
    await assertVenueInGrant(context.grant, input.tenantId, input.venueId, context.database)
    const database = context.database
    const venue = await database.venue.findFirst({
      where: { id: input.venueId, tenantId: input.tenantId },
      select: { name: true, secondLayerEnabled: true, secondLayerLabel: true },
    })
    if (!venue) throw new OperatorNotFoundError()
    const [{ effective, row }, clientRow, allVenuesRow, bot, knowledge] = await Promise.all([
      readGuestModelState(database, input.tenantId, input.venueId),
      readGuideLayerOverride(database, {
        level: 'CLIENT',
        tenantId: input.tenantId,
        workloadId: GUEST_CHAT_WORKLOAD,
      }),
      readGuideLayerOverride(database, { level: 'WORKLOAD', workloadId: GUEST_CHAT_WORKLOAD }),
      getVenueBotConfigurationAction(input, database).catch(() => null),
      resolveGuestKnowledgePolicy(database as never, input).catch(() => null),
    ])
    const layers: Layers = {
      venue: liveOverrideValues(row),
      client: liveOverrideValues(clientRow),
      allVenues: liveOverrideValues(allVenuesRow),
    }
    const deploymentDefault = guestChatDeploymentDefaultModelKey() !== undefined
    const family = guestModelFamilyForKey(effective.primaryModelKey)
    const choiceTitle =
      (GUEST_MODEL_CHOICES as Record<string, { title: string }>)[effective.primaryModelKey]
        ?.title ?? effective.primaryModelKey
    const modelLevel = effective.sources.primaryModelKey
    const generalWebDomains = knowledge?.generalKnowledge.allowedDomainCount ?? 0
    const liveConnectors = knowledge?.liveConnectors.activeCount ?? 0

    const settings = [
      setting(
        'model',
        'Visitor model',
        `${family?.label ?? choiceTitle} (${effective.primaryModelKey})`,
        modelSource(modelLevel, deploymentDefault),
        {
          allowed: OPERATOR_GUEST_MODEL_KEYS.filter((key) => guestModelAvailable(key)),
          layers: layerText(layers, (values) => values.primaryModelKey),
        },
      ),
      setting(
        'fast',
        'Fast (provider priority tier)',
        effective.serviceTier === null
          ? 'not supported by this model'
          : effective.serviceTier === 'fast'
            ? 'on'
            : 'off',
        runtimeSource('serviceTier', effective.sources.serviceTier, layers, deploymentDefault),
        {
          allowed: family
            ? family.serviceTiers.map((tier) => (tier === 'fast' ? 'on' : 'off'))
            : [],
          layers: layerText(layers, (values) => onOff(values.serviceTier)),
        },
      ),
      setting(
        'reasoning',
        'Reasoning effort',
        effective.reasoningEffort ?? (family ? 'model default' : 'not supported by this model'),
        runtimeSource(
          'reasoningEffort',
          effective.sources.reasoningEffort,
          layers,
          deploymentDefault,
        ),
        {
          allowed: family?.reasoningEfforts ?? [],
          layers: layerText(layers, (values) => values.reasoningEffort),
        },
      ),
      setting(
        'voice',
        'Guide voice',
        bot
          ? `${bot.tonePreset} (${bot.personalityMode === 'CUSTOM' ? 'custom personality' : 'preset'})`
          : 'friendly (default)',
        'VENUE_BOT_CONFIGURATION',
        { changeWith: 'venues.propose_bot_configuration' },
      ),
      setting(
        'answerDepth',
        'Answer depth',
        bot?.responseDepth ?? 'BALANCED',
        'VENUE_BOT_CONFIGURATION',
        {
          allowed: ['BRIEF', 'BALANCED', 'DETAILED'],
          changeWith: 'venues.propose_bot_configuration',
        },
      ),
      setting(
        'webSearch',
        'Unrestricted web search',
        'off (never available to visitors)',
        'TORCHIKO_DEFAULT',
        {
          changeWith: 'not changeable: open web is structurally off',
        },
      ),
      setting(
        'generalBackgroundLookup',
        'Allowlisted background lookup',
        generalWebDomains ? `on (${generalWebDomains} allowlisted domains)` : 'off',
        generalWebDomains ? 'TENANT_FEATURE_FLAG' : 'NOT_CONFIGURED',
        {
          changeWith: 'platform release flag (engineering)',
        },
      ),
      setting(
        'liveData',
        'Live data connectors',
        knowledge ? `${liveConnectors} active` : 'unknown',
        liveConnectors > 0 ? 'VENUE' : 'NOT_CONFIGURED',
        {
          changeWith: 'venues.propose_live_data or venues.propose_source_connection',
        },
      ),
      setting(
        'employeeAssistant',
        'Employee assistant (second layer)',
        venue.secondLayerEnabled ? `on, shown as "${venue.secondLayerLabel}"` : 'off',
        venue.secondLayerEnabled ? 'VENUE' : 'NOT_CONFIGURED',
        { changeWith: 'venues.propose_second_layer' },
      ),
      setting(
        'photoInput',
        'Visitor photos',
        'not available yet on this release',
        'NOT_CONFIGURED',
        {
          changeWith: 'ships with the visitor photo release',
        },
      ),
    ]

    return {
      tenantId: input.tenantId,
      venueId: input.venueId,
      venueName: venue.name,
      revision: row?.revision ?? null,
      layers: {
        venue: row?.revision ?? null,
        client: clientRow?.revision ?? null,
        allVenues: allVenuesRow?.revision ?? null,
      },
      settingsFingerprint: aiWorkloadConfigurationFingerprint(effective),
      settings,
      modelChoices: OPERATOR_GUEST_MODEL_KEYS.map((modelKey) => {
        const choiceFamily = guestModelFamilyForKey(modelKey)
        return {
          modelKey,
          title: GUEST_MODEL_CHOICES[modelKey].title,
          description: GUEST_MODEL_CHOICES[modelKey].description,
          available: guestModelAvailable(modelKey),
          current: effective.primaryModelKey === modelKey,
          fastAllowed: choiceFamily?.serviceTiers.includes('fast') ?? false,
          reasoningAllowed: [...(choiceFamily?.reasoningEfforts ?? [])],
          acceptsPhotos: choiceFamily?.imageInput ?? false,
        }
      }),
      howToChange: [
        'Change several at once: guide.propose_settings with model, fast (true/false) and reasoning, plus revision as expectedRevision.',
        'Set a default for all venues of this client: guide.propose_settings with scope "client" (layers.client as expectedRevision); scope "all_venues" sets the Torchiko default.',
        'Return one setting to its default: guide.propose_reset with settings ["fast"] (or "model", "reasoning") and the same scope it was set at.',
        'Undo a change: operator.propose_revert with the proposal id from guide.propose_settings.',
        'Check the next answer used it: guide.inspect_turn (latest answer by default).',
        'Voice and answer depth: venues.propose_bot_configuration.',
      ],
    }
  },
}

const NOT_RECORDED_NOTE =
  'This answer stored no runtime record: it predates runtime recording or was a fallback/failed answer. Nothing is inferred.'

const guideInspectTurn: OperatorReadTool = {
  name: 'guide.inspect_turn',
  capability: 'venues:read',
  async handler(raw, context) {
    const input = OPERATOR_MCP_INPUTS['guide.inspect_turn'].parse(raw)
    await assertVenueInGrant(context.grant, input.tenantId, input.venueId, context.database)
    const scope = { tenantId: input.tenantId, venueId: input.venueId }
    const turn = await context.database.guestChatTurn.findFirst({
      where: {
        ...scope,
        status: 'COMPLETE',
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.sessionId && input.turnSequence !== undefined
          ? { turnSequence: input.turnSequence }
          : {}),
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        sessionId: true,
        turnSequence: true,
        updatedAt: true,
        replayMetadata: true,
        fallbackCode: true,
      },
    })
    if (!turn) {
      return {
        ...scope,
        sessionId: input.sessionId ?? null,
        turnSequence: input.turnSequence ?? null,
        turnId: null,
        completedAt: null,
        state: 'no_turn' as const,
        runtime: null,
        note: 'No completed visitor answer matches.',
      }
    }
    const runtime = GuestChatReplayMetadata.safeParse(turn.replayMetadata).data?.runtime
    const base = {
      ...scope,
      sessionId: turn.sessionId,
      turnSequence: turn.turnSequence,
      turnId: turn.id,
      completedAt: turn.updatedAt.toISOString(),
    }
    if (!runtime)
      return { ...base, state: 'not_recorded' as const, runtime: null, note: NOT_RECORDED_NOTE }
    const { effective: current } = await readGuestModelState(
      context.database,
      input.tenantId,
      input.venueId,
    )
    const matchesCurrentSettings =
      runtime.settingsRevision === aiWorkloadConfigurationFingerprint(current)
    const provider = runtime.providerServiceTier
    const fastConfirmed =
      runtime.requestedServiceTier !== 'fast'
        ? ('not_requested' as const)
        : provider === 'fast' || provider === 'priority'
          ? ('confirmed' as const)
          : provider === null
            ? ('not_confirmed' as const)
            : ('standard_served' as const)
    return {
      ...base,
      state: 'recorded' as const,
      runtime: {
        modelKey: runtime.modelKey,
        provider: runtime.provider,
        model: runtime.model,
        fallbackUsed: runtime.fallbackUsed,
        requestedTier: runtime.requestedServiceTier,
        providerTier: provider ?? 'not reported by provider',
        fastConfirmed,
        reasoningEffort: runtime.requestedReasoningEffort ?? 'model default',
        tools: runtime.tools.map(
          (tool) => `${tool.kind}: ${tool.outcome}${tool.provider ? ` (${tool.provider})` : ''}`,
        ),
        sources: runtime.sourceIds,
        settingsVersion: runtime.settingsRevision,
        matchesCurrentSettings,
      },
      note:
        fastConfirmed === 'not_confirmed'
          ? 'Fast was requested but the provider did not report a tier, so it is not confirmed.'
          : fastConfirmed === 'standard_served'
            ? `Fast was requested but the provider reported "${provider}".`
            : matchesCurrentSettings
              ? 'This answer ran with the current settings. Values are what it actually used.'
              : 'This answer ran with earlier settings; send a new message to test the current ones.',
    }
  },
}

export const guideSettingsReadTools: readonly OperatorReadTool[] = [
  guideGetSettings,
  guideInspectTurn,
]
