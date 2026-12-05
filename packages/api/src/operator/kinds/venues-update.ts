import { createHash } from 'node:crypto'

import type { JsonValue } from '@pathfinder/contracts/mcp-v0'
import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'
import {
  getVenueBotConfigurationAction,
  updateVenueAction,
  updateVenueAiConfigAction,
  updateVenueBotConfigurationAction,
  updateConversationLearningPolicy,
  updateVenueChatDesignAction,
  ConversationLearningActionError,
  VenueActionError,
} from '@pathfinder/db'

import type { OperatorDatabase } from '../audit'
import { assertVenueInGrant, OperatorNotFoundError } from '../grants'
import {
  OperatorStaleError,
  type OperatorApplyContext,
  type OperatorKindContext,
  type OperatorProposalKind,
  type StoredOperatorProposal,
} from '../proposals'
import { venueActor } from './shared'

const input = OPERATOR_MCP_INPUTS['venues.propose_update']
type UpdateArgs = ReturnType<typeof input.parse>

const DETAIL_FIELDS = ['name', 'description', 'guideNotes', 'category', 'guideMode'] as const
const AI_FIELDS = [
  'aiGuideName',
  'aiGuideNotes',
  'aiTone',
  'tonePreset',
  'aiFeaturedPlaceId',
] as const
const DESIGN_FIELDS = ['chatBannerUrl', 'chatLogoUrl', 'chatShowPhotos', 'chatShowLinks'] as const
const BOT_FIELDS = ['responseDepth', 'greeting', 'publicDisplayName'] as const
/** Fields the canonical actions accept as null (cleared); every other field needs a value. */
const NULLABLE_FIELDS: ReadonlySet<string> = new Set([
  'aiGuideName',
  'aiGuideNotes',
  'aiFeaturedPlaceId',
  'chatBannerUrl',
  'chatLogoUrl',
])

function pick<T extends object, K extends keyof T>(args: T, keys: readonly K[]) {
  return Object.fromEntries(
    keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]),
  ) as Partial<Pick<T, K>>
}

const nonEmpty = (value: object) => Object.keys(value).length > 0

async function readVenue(database: OperatorDatabase, tenantId: string, venueId: string) {
  return database.venue.findFirst({
    where: { id: venueId, tenantId },
    select: {
      id: true,
      updatedAt: true,
      name: true,
      description: true,
      guideNotes: true,
      category: true,
      guideMode: true,
      defaultCenterLat: true,
      defaultCenterLng: true,
      aiFeaturedPlaceId: true,
      aiGuideName: true,
      aiGuideNotes: true,
      aiTone: true,
      tonePreset: true,
      chatBannerUrl: true,
      chatLogoUrl: true,
      chatBannerDerivativeId: true,
      chatBannerDerivativeReceipt: true,
      chatLogoDerivativeId: true,
      chatLogoDerivativeReceipt: true,
      chatShowPhotos: true,
      chatShowLinks: true,
      conversationLearningPolicy: true,
    },
  })
}

type VenueRow = NonNullable<Awaited<ReturnType<typeof readVenue>>>

/** Everything a revert needs: the venue fields and the guide presentation it may restore. */
async function readSnapshot(database: OperatorDatabase, tenantId: string, venueId: string) {
  const venue = await readVenue(database, tenantId, venueId)
  if (!venue) return null
  const bot = await database.venueBotConfiguration.findFirst({
    where: { tenantId, venueId },
    select: { responseDepth: true, greeting: true, publicDisplayName: true },
  })
  return {
    ...venue,
    bot: bot ?? { responseDepth: 'BALANCED', greeting: null, publicDisplayName: null },
  }
}

type VenueSnapshot = VenueRow & {
  updatedAt: string
  bot: { responseDepth: string; greeting: string | null; publicDisplayName: string | null }
}

type VenueChange = Omit<UpdateArgs, 'tenantId' | 'venueId' | 'operationId' | 'expectedUpdatedAt'>
type DesignRestore = Readonly<{
  chatBannerDerivativeId?: string | null
  chatBannerDerivativeReceipt?: unknown
  chatLogoDerivativeId?: string | null
  chatLogoDerivativeReceipt?: unknown
}>

/** A concurrent edit is a stale target, not a failure with an unknown outcome. */
async function guard<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    if (error instanceof VenueActionError && error.code === 'CONFLICT') {
      throw new OperatorStaleError(error.message)
    }
    if (error instanceof VenueActionError && error.code === 'NOT_FOUND') {
      throw new OperatorNotFoundError()
    }
    if (error instanceof ConversationLearningActionError) {
      if (error.code === 'CONFLICT') throw new OperatorStaleError(error.message)
      if (error.code === 'NOT_FOUND') throw new OperatorNotFoundError()
    }
    throw error
  }
}

/**
 * Changes a venue's details, AI settings, branding images, guide presentation and tone in
 * one operation, through the same canonical actions the dashboard uses. Each group is a separate
 * write at the venue's then-current version, so only the first is bound to expectedUpdatedAt.
 * Reversible: a revert restores exactly the fields this proposal changed.
 */
export const venuesUpdateKind: OperatorProposalKind<UpdateArgs> = {
  kind: 'venues.update',
  tool: 'venues.propose_update',
  capability: 'venues:propose',
  parse: (raw) => input.parse(raw),
  target: (args) => ({ tenantId: args.tenantId, venueId: args.venueId }),
  authorize: (args, context: OperatorKindContext) =>
    assertVenueInGrant(context.grant, args.tenantId, args.venueId, context.database),
  targetVersion: async (args) =>
    args.expectedUpdatedAt ? new Date(args.expectedUpdatedAt).toISOString() : null,
  currentVersion: async (args, context) =>
    (await readVenue(context.database, args.tenantId, args.venueId))?.updatedAt.toISOString() ??
    null,
  describe: (args) => ({
    title: 'Update venue settings',
    lines: Object.entries(args)
      .filter(([key]) => !['tenantId', 'venueId', 'operationId', 'expectedUpdatedAt'].includes(key))
      .map(([key, value]) => `${key} → ${value === null ? 'cleared' : JSON.stringify(value)}`),
  }),
  snapshot: async (args, context) =>
    JSON.parse(
      JSON.stringify(await readSnapshot(context.database, args.tenantId, args.venueId)),
    ) as JsonValue,
  apply: async (args, context: OperatorApplyContext) => {
    const change: Record<string, unknown> = { ...args }
    for (const key of ['tenantId', 'venueId', 'operationId', 'expectedUpdatedAt'])
      delete change[key]
    return applyChange(context, args.tenantId, args.venueId, change as VenueChange)
  },
  revert: revertVenueUpdate,
}

/**
 * Restores the fields the original proposal changed to their recorded before values. Refused as
 * stale when the venue changed again since, so a revert never overwrites someone else's edit.
 */
async function revertVenueUpdate(original: StoredOperatorProposal, context: OperatorApplyContext) {
  const before = original.beforeSnapshot as VenueSnapshot | null
  const after = original.afterSnapshot as VenueSnapshot | null
  const tenantId = original.targetTenantId
  const venueId = original.targetVenueId
  if (!before || !after || !tenantId || !venueId) {
    throw new OperatorStaleError('The original snapshot is incomplete.')
  }
  const current = await readVenue(context.database, tenantId, venueId)
  if (!current) throw new OperatorNotFoundError()
  if (current.updatedAt.toISOString() !== after.updatedAt) {
    throw new OperatorStaleError('The venue changed after this update; read it and propose again.')
  }
  const changed = new Set(Object.keys(input.parse(original.args)))
  const restore: Record<string, unknown> = {}
  const design: Record<string, unknown> = {}
  for (const key of [...DETAIL_FIELDS, ...AI_FIELDS, ...DESIGN_FIELDS] as const) {
    if (!changed.has(key)) continue
    const value = before[key as keyof VenueRow]
    if (value === null) {
      // Detail text fields are stored nullable but written as text; empty is the cleared form.
      if (key === 'description' || key === 'guideNotes' || key === 'category') restore[key] = ''
      // A legacy row may hold null where the action only takes a value; leave the field alone.
      else if (NULLABLE_FIELDS.has(key)) restore[key] = null
      continue
    }
    restore[key] = value
  }
  if (changed.has('defaultCenter')) {
    restore.defaultCenter =
      before.defaultCenterLat !== null && before.defaultCenterLng !== null
        ? { lat: before.defaultCenterLat, lng: before.defaultCenterLng }
        : null
  }
  for (const key of BOT_FIELDS) {
    if (changed.has(key)) restore[key] = before.bot[key]
  }
  if (changed.has('conversationLearningPolicy')) {
    restore.conversationLearningPolicy = before.conversationLearningPolicy
  }
  for (const key of ['chatBanner', 'chatLogo'] as const) {
    if (!changed.has(`${key}Url`) || !before[`${key}DerivativeId`]) continue
    design[`${key}DerivativeId`] = before[`${key}DerivativeId`]
    design[`${key}DerivativeReceipt`] = before[`${key}DerivativeReceipt`]
  }
  const outcome = await applyChange(
    context,
    tenantId,
    venueId,
    restore as VenueChange,
    design as DesignRestore,
  )
  return { result: { ...outcome.result, reverted: original.id }, after: outcome.after }
}

/**
 * The learning action keys its audit row and replay on a UUID. Deriving it from the operator
 * operation keeps a retry idempotent without reusing the operation's own identifier.
 */
function derivedOperationId(operationId: string, purpose: string): string {
  const hex = createHash('sha256').update(`${operationId}:${purpose}`).digest('hex')
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function applyChange(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  change: VenueChange,
  designRestore: DesignRestore = {},
) {
  const database = context.database
  const changed: string[] = []
  const current = async () => {
    const venue = await readVenue(database, tenantId, venueId)
    if (!venue) throw new OperatorNotFoundError()
    return venue.updatedAt
  }

  const details = {
    ...pick(change, DETAIL_FIELDS),
    ...(change.defaultCenter !== undefined
      ? {
          defaultCenterLat: change.defaultCenter?.lat ?? null,
          defaultCenterLng: change.defaultCenter?.lng ?? null,
        }
      : {}),
  }
  if (nonEmpty(details)) {
    await guard(() =>
      current().then((updatedAt) =>
        updateVenueAction(
          {
            tenantId,
            venueId,
            expectedUpdatedAt: updatedAt,
            actor: venueActor(context.actor, 'OWNER'),
            fields: details,
          },
          database,
        ),
      ),
    )
    changed.push(
      ...Object.keys(details).filter((key) => !key.startsWith('defaultCenter')),
      ...(change.defaultCenter !== undefined ? ['defaultCenter'] : []),
    )
  }

  if (change.conversationLearningPolicy !== undefined) {
    const policy = change.conversationLearningPolicy
    await guard(() =>
      current().then((updatedAt) =>
        updateConversationLearningPolicy(
          {
            tenantId,
            venueId,
            policy,
            expectedUpdatedAt: updatedAt,
            actor: { type: 'PLATFORM_ADMIN', id: context.actor.id },
            operationId: derivedOperationId(context.operationId, 'conversation-learning'),
          },
          database,
        ),
      ),
    )
    changed.push('conversationLearningPolicy')
  }

  const ai = pick(change, AI_FIELDS)
  if (nonEmpty(ai)) {
    await guard(() =>
      current().then((updatedAt) =>
        updateVenueAiConfigAction(
          {
            tenantId,
            venueId,
            expectedUpdatedAt: updatedAt,
            actor: venueActor(context.actor, 'OWNER'),
            fields: ai,
          },
          database,
        ),
      ),
    )
    changed.push(...Object.keys(ai))
  }

  const design = pick(change, DESIGN_FIELDS)
  if (nonEmpty(design)) {
    // A link replaces any reviewed derivative, which would otherwise take precedence. A revert
    // restores the derivative that was in place instead.
    const fields = {
      ...design,
      ...(design.chatBannerUrl !== undefined
        ? { chatBannerDerivativeId: null, chatBannerDerivativeReceipt: null }
        : {}),
      ...(design.chatLogoUrl !== undefined
        ? { chatLogoDerivativeId: null, chatLogoDerivativeReceipt: null }
        : {}),
      ...designRestore,
    } as Parameters<typeof updateVenueChatDesignAction>[0]['fields']
    await guard(() =>
      current().then((updatedAt) =>
        updateVenueChatDesignAction(
          { tenantId, venueId, expectedUpdatedAt: updatedAt, actor: context.actor, fields },
          database,
        ),
      ),
    )
    changed.push(...Object.keys(design))
  }

  const bot = pick(change, BOT_FIELDS)
  if (nonEmpty(bot)) {
    await guard(async () => {
      const configuration = await getVenueBotConfigurationAction({ tenantId, venueId }, database)
      return updateVenueBotConfigurationAction(
        {
          tenantId,
          venueId,
          expectedRevision: configuration.revision,
          actor: venueActor(context.actor, 'OWNER'),
          fields: bot,
        },
        database,
      )
    })
    changed.push(...Object.keys(bot))
  }

  const after = await readSnapshot(database, tenantId, venueId)
  return {
    result: {
      venueId,
      changed,
      updatedAt: after?.updatedAt.toISOString() ?? null,
    },
    after: JSON.parse(JSON.stringify(after)) as JsonValue,
  }
}
