import type { JsonValue } from '@pathfinder/contracts/mcp-v0'
import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'
import {
  CatalogItemFieldsInput,
  catalogItemFieldsFromRow,
} from '@pathfinder/contracts/venue-catalog'
import {
  RecommendationActionError,
  recommendationPolicySelect,
  saveVenueCatalogItemAction,
  setVenueCatalogItemArchivedAction,
  venueCatalogItemSelect,
  venueCatalogItemWriteData,
  setVenueCatalogItemPriorityAction,
  upsertVenueRecommendationPolicyAction,
  type CatalogCommercialPriority,
  type RecommendationPolicyValues,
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

/**
 * Operator writes for venue recommendations: the policy (on/off and limits) and each catalog
 * item's staff-only priority. Both go through the canonical db actions the dashboard uses and are
 * revertible from their recorded before state.
 */

/** A proposal that can never apply as written (for example a route place of another venue). */
export class RecommendationInputError extends Error {
  readonly code = 'CATALOG_ITEM_INVALID'
}

const actorOf = (context: OperatorApplyContext) => ({ id: context.actor.id, role: 'OWNER' })

async function guard<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    if (error instanceof RecommendationActionError) {
      if (error.code === 'NOT_FOUND') throw new OperatorNotFoundError()
      if (error.code === 'INVALID_INPUT') throw new RecommendationInputError(error.message)
      throw new OperatorStaleError(error.message)
    }
    throw error
  }
}

// ---------------------------------------------------------------------------
// policy
// ---------------------------------------------------------------------------

const policyInput = OPERATOR_MCP_INPUTS['venues.propose_recommendation_policy']
type PolicyArgs = ReturnType<typeof policyInput.parse>

type PolicyFields = Omit<RecommendationPolicyValues, 'expiresAt'> & { expiresAt: string | null }
type PolicyState = (PolicyFields & { version: number }) | null

async function readPolicy(
  database: OperatorDatabase,
  tenantId: string,
  venueId: string,
): Promise<PolicyState> {
  const row = await database.venueRecommendationPolicy.findFirst({
    where: { tenantId, venueId },
    select: recommendationPolicySelect,
  })
  if (!row) return null
  return {
    version: row.version,
    enabled: row.enabled,
    maxBoost: row.maxBoost,
    maxUnsolicitedPerSession: row.maxUnsolicitedPerSession,
    factMaxAgeDays: row.factMaxAgeDays,
    availabilityMaxAgeHours: row.availabilityMaxAgeHours,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    ownerLabel: row.ownerLabel,
  }
}

async function writePolicy(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  expectedVersion: number | null,
  values: PolicyFields,
) {
  await guard(() =>
    upsertVenueRecommendationPolicyAction(
      {
        tenantId,
        venueId,
        expectedVersion: expectedVersion ?? undefined,
        values: { ...values, expiresAt: values.expiresAt ? new Date(values.expiresAt) : null },
        actor: actorOf(context),
      },
      context.database,
    ),
  )
  const after = await readPolicy(context.database, tenantId, venueId)
  return {
    result: { venueId, version: after?.version ?? null, enabled: after?.enabled ?? false },
    after: after as unknown as JsonValue,
  }
}

function policyValues(args: PolicyArgs): PolicyFields {
  return {
    enabled: args.enabled,
    maxBoost: args.maxBoost,
    maxUnsolicitedPerSession: args.maxUnsolicitedPerSession,
    factMaxAgeDays: args.factMaxAgeDays,
    availabilityMaxAgeHours: args.availabilityMaxAgeHours,
    expiresAt: args.expiresAt,
    ownerLabel: args.ownerLabel,
  }
}

export const venueRecommendationPolicyKind: OperatorProposalKind<PolicyArgs> = {
  kind: 'venues.recommendation-policy',
  tool: 'venues.propose_recommendation_policy',
  capability: 'venues:propose',
  parse: (raw) => policyInput.parse(raw),
  target: (args) => ({ tenantId: args.tenantId, venueId: args.venueId }),
  authorize: (args, context: OperatorKindContext) =>
    assertVenueInGrant(context.grant, args.tenantId, args.venueId, context.database),
  targetVersion: async (args) =>
    args.expectedVersion === null ? 'none' : String(args.expectedVersion),
  currentVersion: async (args, context) => {
    const policy = await readPolicy(context.database, args.tenantId, args.venueId)
    return policy ? String(policy.version) : 'none'
  },
  describe: (args) => ({
    title: args.enabled ? 'Turn venue recommendations on' : 'Turn venue recommendations off',
    lines: [
      `boost up to ${args.maxBoost}, at most ${args.maxUnsolicitedPerSession} unasked-for per visit`,
      `facts within ${args.factMaxAgeDays} days, availability within ${args.availabilityMaxAgeHours} hours`,
      args.expiresAt ? `stops on ${args.expiresAt}` : 'no end date',
      `owner shown to staff: ${args.ownerLabel}`,
    ],
  }),
  snapshot: async (args, context) =>
    (await readPolicy(context.database, args.tenantId, args.venueId)) as unknown as JsonValue,
  apply: (args, context) =>
    writePolicy(context, args.tenantId, args.venueId, args.expectedVersion, policyValues(args)),
  /** Restores the recorded limits; a venue that had no policy is turned off, not deleted. */
  revert: async (original: StoredOperatorProposal, context) => {
    const before = original.beforeSnapshot as PolicyState
    const after = original.afterSnapshot as PolicyState
    if (!after || !original.targetTenantId || !original.targetVenueId) {
      throw new OperatorStaleError('The original snapshot is incomplete.')
    }
    const restore = before ?? { ...after, enabled: false }
    return writePolicy(context, original.targetTenantId, original.targetVenueId, after.version, {
      enabled: restore.enabled,
      maxBoost: restore.maxBoost,
      maxUnsolicitedPerSession: restore.maxUnsolicitedPerSession,
      factMaxAgeDays: restore.factMaxAgeDays,
      availabilityMaxAgeHours: restore.availabilityMaxAgeHours,
      expiresAt: restore.expiresAt,
      ownerLabel: restore.ownerLabel,
    })
  },
}

// ---------------------------------------------------------------------------
// catalog item priority
// ---------------------------------------------------------------------------

const priorityInput = OPERATOR_MCP_INPUTS['venues.propose_catalog_priority']
type PriorityArgs = ReturnType<typeof priorityInput.parse>
type PriorityState = { itemId: string; priority: CatalogCommercialPriority }

async function readPriority(
  database: OperatorDatabase,
  tenantId: string,
  venueId: string,
  itemId: string,
): Promise<PriorityState | null> {
  const item = await database.venueCatalogItem.findFirst({
    where: { id: itemId, tenantId, venueId, archivedAt: null },
    select: { id: true },
  })
  if (!item) return null
  const row = await database.venueCatalogItemPriority.findFirst({
    where: { tenantId, venueId, itemId },
    select: { priority: true },
  })
  return { itemId, priority: row?.priority ?? 'NORMAL' }
}

async function writePriority(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  itemId: string,
  priority: CatalogCommercialPriority,
) {
  const saved = await guard(() =>
    setVenueCatalogItemPriorityAction(
      { tenantId, venueId, itemId, priority, actor: actorOf(context) },
      context.database,
    ),
  )
  const after: PriorityState = { itemId, priority: saved.commercialPriority }
  return {
    result: { venueId, itemId, priority: saved.commercialPriority },
    after: after as unknown as JsonValue,
  }
}

export const venueCatalogPriorityKind: OperatorProposalKind<PriorityArgs> = {
  kind: 'venues.catalog-priority',
  tool: 'venues.propose_catalog_priority',
  capability: 'venues:propose',
  parse: (raw) => priorityInput.parse(raw),
  target: (args) => ({ tenantId: args.tenantId, venueId: args.venueId }),
  authorize: async (args, context: OperatorKindContext) => {
    await assertVenueInGrant(context.grant, args.tenantId, args.venueId, context.database)
    if (!(await readPriority(context.database, args.tenantId, args.venueId, args.itemId)))
      throw new OperatorNotFoundError()
  },
  targetVersion: async () => null,
  currentVersion: async () => null,
  describe: (args) => ({
    title: 'Set staff-only catalog priority',
    lines: [`item ${args.itemId} → ${args.priority}`, 'Visitors never see this priority.'],
  }),
  snapshot: async (args, context) =>
    (await readPriority(
      context.database,
      args.tenantId,
      args.venueId,
      args.itemId,
    )) as unknown as JsonValue,
  apply: (args, context) =>
    writePriority(context, args.tenantId, args.venueId, args.itemId, args.priority),
  /** Restores the previous priority unless someone has changed it again since. */
  revert: async (original: StoredOperatorProposal, context) => {
    const before = original.beforeSnapshot as PriorityState | null
    const after = original.afterSnapshot as PriorityState | null
    const tenantId = original.targetTenantId
    const venueId = original.targetVenueId
    if (!before || !after || !tenantId || !venueId) {
      throw new OperatorStaleError('The original snapshot is incomplete.')
    }
    const current = await readPriority(context.database, tenantId, venueId, after.itemId)
    if (!current) throw new OperatorNotFoundError()
    if (current.priority !== after.priority) {
      throw new OperatorStaleError('The priority changed after this proposal; read it again.')
    }
    return writePriority(context, tenantId, venueId, after.itemId, before.priority)
  },
}

// ---------------------------------------------------------------------------
// catalog item facts
// ---------------------------------------------------------------------------

const itemInput = OPERATOR_MCP_INPUTS['venues.propose_catalog_item']
type ItemArgs = ReturnType<typeof itemInput.parse>
type ItemState = {
  itemId: string
  stableKey: string
  version: number
  archived: boolean
  fields: Record<string, unknown>
}

async function readItem(
  database: OperatorDatabase,
  tenantId: string,
  venueId: string,
  itemId: string,
): Promise<ItemState | null> {
  const row = await database.venueCatalogItem.findFirst({
    where: { id: itemId, tenantId, venueId },
    select: venueCatalogItemSelect,
  })
  if (!row) return null
  return {
    itemId: row.id,
    stableKey: row.stableKey,
    version: row.version,
    archived: row.archivedAt !== null,
    fields: catalogItemFieldsFromRow(row),
  }
}

async function saveItem(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  target: { itemId?: string; expectedVersion?: number; stableKey?: string },
  fields: unknown,
) {
  const parsed = CatalogItemFieldsInput.parse(fields)
  const saved = await guard(() =>
    saveVenueCatalogItemAction(
      {
        tenantId,
        venueId,
        itemId: target.itemId,
        expectedVersion: target.expectedVersion,
        stableKey: target.stableKey,
        data: venueCatalogItemWriteData(parsed),
        actor: actorOf(context),
      },
      context.database,
    ),
  )
  return itemOutcome(context, tenantId, venueId, saved.id)
}

async function archiveItem(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  itemId: string,
  expectedVersion: number,
  archived: boolean,
) {
  await guard(() =>
    setVenueCatalogItemArchivedAction(
      { tenantId, venueId, itemId, expectedVersion, archived, actor: actorOf(context) },
      context.database,
    ),
  )
  return itemOutcome(context, tenantId, venueId, itemId)
}

async function itemOutcome(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  itemId: string,
) {
  const after = await readItem(context.database, tenantId, venueId, itemId)
  if (!after) throw new OperatorNotFoundError()
  return {
    result: { venueId, itemId, version: after.version, archived: after.archived },
    after: after as unknown as JsonValue,
  }
}

export const venueCatalogItemKind: OperatorProposalKind<ItemArgs> = {
  kind: 'venues.catalog-item',
  tool: 'venues.propose_catalog_item',
  capability: 'venues:propose',
  parse: (raw) => itemInput.parse(raw),
  target: (args) => ({ tenantId: args.tenantId, venueId: args.venueId }),
  authorize: async (args, context: OperatorKindContext) => {
    await assertVenueInGrant(context.grant, args.tenantId, args.venueId, context.database)
    if (args.fields) CatalogItemFieldsInput.parse(args.fields)
    if (
      args.itemId !== undefined &&
      !(await readItem(context.database, args.tenantId, args.venueId, args.itemId))
    )
      throw new OperatorNotFoundError()
  },
  targetVersion: async (args) => (args.itemId === undefined ? null : String(args.expectedVersion)),
  currentVersion: async (args, context) => {
    if (args.itemId === undefined) return null
    const item = await readItem(context.database, args.tenantId, args.venueId, args.itemId)
    return item ? String(item.version) : null
  },
  describe: (args) => ({
    title:
      args.action === 'save'
        ? args.itemId
          ? 'Update catalog item facts'
          : 'Add catalog item'
        : args.action === 'archive'
          ? 'Archive catalog item (visitors stop seeing it)'
          : 'Restore archived catalog item',
    lines: [
      args.itemId
        ? `item ${args.itemId} at version ${args.expectedVersion}`
        : `new ${args.stableKey}`,
      ...(args.fields
        ? [
            `${String(args.fields.name)} (${String(args.fields.category)}), availability ${String(args.fields.availability)}`,
          ]
        : []),
    ],
  }),
  snapshot: async (args, context) =>
    (args.itemId === undefined
      ? null
      : await readItem(
          context.database,
          args.tenantId,
          args.venueId,
          args.itemId,
        )) as unknown as JsonValue,
  apply: (args, context) => {
    if (args.action === 'save')
      return saveItem(
        context,
        args.tenantId,
        args.venueId,
        {
          ...(args.itemId !== undefined ? { itemId: args.itemId } : {}),
          ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
          ...(args.stableKey !== undefined ? { stableKey: args.stableKey } : {}),
        },
        args.fields,
      )
    return archiveItem(
      context,
      args.tenantId,
      args.venueId,
      args.itemId!,
      args.expectedVersion!,
      args.action === 'archive',
    )
  },
  /**
   * A new item is archived; replaced facts are restored; archive and restore undo each other.
   * Always at the version this proposal left, so a later edit makes the revert stale.
   */
  revert: async (original: StoredOperatorProposal, context) => {
    const before = original.beforeSnapshot as ItemState | null
    const after = original.afterSnapshot as ItemState | null
    const tenantId = original.targetTenantId
    const venueId = original.targetVenueId
    if (!after || !tenantId || !venueId) {
      throw new OperatorStaleError('The original snapshot is incomplete.')
    }
    if (!before) return archiveItem(context, tenantId, venueId, after.itemId, after.version, true)
    if (before.archived !== after.archived)
      return archiveItem(context, tenantId, venueId, after.itemId, after.version, before.archived)
    return saveItem(
      context,
      tenantId,
      venueId,
      { itemId: after.itemId, expectedVersion: after.version },
      before.fields,
    )
  },
}

export const VENUE_RECOMMENDATION_KINDS = [
  venueRecommendationPolicyKind,
  venueCatalogPriorityKind,
  venueCatalogItemKind,
]
