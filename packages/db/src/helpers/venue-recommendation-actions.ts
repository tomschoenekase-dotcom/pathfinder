import type { CatalogItemFields } from '@pathfinder/contracts/venue-catalog'
import * as prismaClient from '@prisma/client'

import { db } from '../client'
import { writeAuditLogStrict } from './audit'

/**
 * Canonical writes for a venue's recommendation policy and its OPERATOR-only catalog priorities.
 * The dashboard and the operator MCP both call these, so validation, versioning and audit stay in
 * one place. Commercial priority is never part of any guest-visible context.
 */

export type RecommendationActor = Readonly<{ id: string; role: string }>
export type RecommendationActionClient = Pick<typeof db, '$transaction'>
export type CatalogCommercialPriority = 'LOW' | 'NORMAL' | 'HIGH'

export class RecommendationActionError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'CONFLICT' | 'INVALID_INPUT',
    message: string,
  ) {
    super(message)
    this.name = 'RecommendationActionError'
  }
}

export const recommendationPolicySelect = {
  id: true,
  venueId: true,
  version: true,
  enabled: true,
  maxBoost: true,
  maxUnsolicitedPerSession: true,
  factMaxAgeDays: true,
  availabilityMaxAgeHours: true,
  expiresAt: true,
  ownerUserId: true,
  ownerLabel: true,
  updatedAt: true,
} as const

export type RecommendationPolicyValues = Readonly<{
  enabled: boolean
  maxBoost: number
  maxUnsolicitedPerSession: number
  factMaxAgeDays: number
  availabilityMaxAgeHours: number
  expiresAt: Date | null
  ownerLabel: string
}>

function auditActor(actor: RecommendationActor) {
  return { actorId: actor.id, actorRole: actor.role, actorType: 'HUMAN' as const }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    Boolean(error) && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002'
  )
}

async function requireVenue(tx: typeof db, tenantId: string, venueId: string) {
  const venue = await tx.venue.findFirst({ where: { id: venueId, tenantId }, select: { id: true } })
  if (!venue) throw new RecommendationActionError('NOT_FOUND', 'Venue not found')
}

/**
 * Creates the policy (expectedVersion undefined) or updates it at exactly expectedVersion.
 * Any other combination is a conflict, so a stale screen or proposal never overwrites a change.
 */
export async function upsertVenueRecommendationPolicyAction(
  input: Readonly<{
    tenantId: string
    venueId: string
    expectedVersion: number | undefined
    values: RecommendationPolicyValues
    actor: RecommendationActor
  }>,
  client: RecommendationActionClient = db,
) {
  const { tenantId, venueId, values, actor } = input
  try {
    return await client.$transaction(async (rawTx) => {
      const tx = rawTx as unknown as typeof db
      await requireVenue(tx, tenantId, venueId)
      const existing = await tx.venueRecommendationPolicy.findFirst({
        where: { tenantId, venueId },
        select: recommendationPolicySelect,
      })
      if (!existing) {
        if (input.expectedVersion !== undefined)
          throw new RecommendationActionError('CONFLICT', 'The policy no longer exists.')
        const created = await tx.venueRecommendationPolicy.create({
          data: {
            ...values,
            tenantId,
            venueId,
            version: 1,
            ownerUserId: actor.id,
            createdBy: actor.id,
            updatedBy: actor.id,
          },
          select: recommendationPolicySelect,
        })
        await writeAuditLogStrict(
          {
            ...auditActor(actor),
            tenantId,
            action: 'venue-recommendation-policy.created',
            targetType: 'VenueRecommendationPolicy',
            targetId: created.id,
            afterState: { venueId, version: 1, ...values },
          },
          tx,
        )
        return created
      }
      if (input.expectedVersion !== existing.version)
        throw new RecommendationActionError(
          'CONFLICT',
          'The policy changed in another session. Refresh and try again.',
        )
      const result = await tx.venueRecommendationPolicy.updateMany({
        where: { id: existing.id, tenantId, venueId, version: existing.version },
        data: { ...values, updatedBy: actor.id, version: { increment: 1 } },
      })
      if (result.count === 0)
        throw new RecommendationActionError('CONFLICT', 'The policy changed concurrently.')
      const row = await tx.venueRecommendationPolicy.findFirstOrThrow({
        where: { id: existing.id, tenantId, venueId },
        select: recommendationPolicySelect,
      })
      await writeAuditLogStrict(
        {
          ...auditActor(actor),
          tenantId,
          action: 'venue-recommendation-policy.updated',
          targetType: 'VenueRecommendationPolicy',
          targetId: row.id,
          beforeState: {
            version: existing.version,
            enabled: existing.enabled,
            maxBoost: existing.maxBoost,
            maxUnsolicitedPerSession: existing.maxUnsolicitedPerSession,
            expiresAt: existing.expiresAt?.toISOString() ?? null,
          },
          afterState: { version: row.version, ...values },
        },
        tx,
      )
      return row
    })
  } catch (error) {
    if (isUniqueViolation(error))
      throw new RecommendationActionError('CONFLICT', 'A policy already exists for this venue.')
    throw error
  }
}

/** Sets one active catalog item's OPERATOR-only commercial priority. */
export async function setVenueCatalogItemPriorityAction(
  input: Readonly<{
    tenantId: string
    venueId: string
    itemId: string
    priority: CatalogCommercialPriority
    actor: RecommendationActor
  }>,
  client: RecommendationActionClient = db,
) {
  const { tenantId, venueId, actor } = input
  return client.$transaction(async (rawTx) => {
    const tx = rawTx as unknown as typeof db
    await requireVenue(tx, tenantId, venueId)
    const item = await tx.venueCatalogItem.findFirst({
      where: { id: input.itemId, tenantId, venueId, archivedAt: null },
      select: { id: true },
    })
    if (!item) throw new RecommendationActionError('NOT_FOUND', 'Catalog item not found')
    const before = await tx.venueCatalogItemPriority.findFirst({
      where: { tenantId, venueId, itemId: item.id },
      select: { priority: true },
    })
    await tx.venueCatalogItemPriority.upsert({
      where: { tenantId_venueId_itemId: { tenantId, venueId, itemId: item.id } },
      create: {
        tenantId,
        venueId,
        itemId: item.id,
        audience: 'OPERATOR',
        priority: input.priority,
        updatedBy: actor.id,
      },
      update: { priority: input.priority, updatedBy: actor.id },
    })
    await writeAuditLogStrict(
      {
        ...auditActor(actor),
        tenantId,
        action: 'venue-catalog-item.priority-changed',
        targetType: 'VenueCatalogItem',
        targetId: item.id,
        beforeState: { priority: before?.priority ?? 'NORMAL' },
        afterState: { priority: input.priority, audience: 'OPERATOR' },
      },
      tx,
    )
    return {
      itemId: item.id,
      commercialPriority: input.priority,
      previousPriority: before?.priority ?? ('NORMAL' as const),
    }
  })
}

// ---------------------------------------------------------------------------
// catalog items (guest-safe facts)
// ---------------------------------------------------------------------------

export const venueCatalogItemSelect = {
  id: true,
  venueId: true,
  stableKey: true,
  version: true,
  category: true,
  name: true,
  description: true,
  placeId: true,
  routeNote: true,
  priceMinor: true,
  currency: true,
  sizeLabel: true,
  priceObservedAt: true,
  effectiveFrom: true,
  effectiveUntil: true,
  availability: true,
  availabilityObservedAt: true,
  hours: true,
  seasonalWindows: true,
  ingredients: true,
  allergens: true,
  dietary: true,
  sources: true,
  lastVerifiedAt: true,
  allowedClaims: true,
  archivedAt: true,
  updatedAt: true,
} as const

/** The item columns a writer sets; validated by CatalogItemFieldsInput before it gets here. */
export type VenueCatalogItemWriteData = Omit<
  prismaClient.Prisma.VenueCatalogItemUncheckedCreateInput,
  | 'id'
  | 'tenantId'
  | 'venueId'
  | 'stableKey'
  | 'version'
  | 'archivedAt'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** Maps validated item facts to columns. Null hours are stored as an empty object. */
export function venueCatalogItemWriteData(fields: CatalogItemFields): VenueCatalogItemWriteData {
  return {
    category: fields.category,
    name: fields.name,
    description: fields.description,
    placeId: fields.placeId,
    routeNote: fields.routeNote,
    priceMinor: fields.priceMinor,
    currency: fields.currency,
    sizeLabel: fields.sizeLabel,
    priceObservedAt: fields.priceObservedAt,
    effectiveFrom: fields.effectiveFrom,
    effectiveUntil: fields.effectiveUntil,
    availability: fields.availability,
    availabilityObservedAt: fields.availabilityObservedAt,
    hours: fields.hours ?? {},
    seasonalWindows: fields.seasonalWindows,
    ingredients: fields.ingredients,
    allergens: fields.allergens,
    dietary: fields.dietary,
    sources: fields.sources,
    lastVerifiedAt: fields.lastVerifiedAt,
    allowedClaims: fields.allowedClaims,
  }
}

/**
 * Creates an item (itemId undefined, stableKey required) or replaces an active item's facts at
 * exactly expectedVersion. A route place must belong to the same venue.
 */
export async function saveVenueCatalogItemAction(
  input: Readonly<{
    tenantId: string
    venueId: string
    itemId?: string | undefined
    expectedVersion?: number | undefined
    stableKey?: string | undefined
    data: VenueCatalogItemWriteData
    actor: RecommendationActor
  }>,
  client: RecommendationActionClient = db,
) {
  const { tenantId, venueId, actor, data } = input
  try {
    return await client.$transaction(async (rawTx) => {
      const tx = rawTx as unknown as typeof db
      await requireVenue(tx, tenantId, venueId)
      if (data.placeId) {
        const place = await tx.place.findFirst({
          where: { id: data.placeId, tenantId, venueId },
          select: { id: true },
        })
        if (!place) throw new RecommendationActionError('INVALID_INPUT', 'Route place not found')
      }
      if (input.itemId === undefined) {
        if (!input.stableKey)
          throw new RecommendationActionError('INVALID_INPUT', 'A new item needs a stable key')
        const created = await tx.venueCatalogItem.create({
          data: {
            ...data,
            tenantId,
            venueId,
            stableKey: input.stableKey,
            createdBy: actor.id,
            updatedBy: actor.id,
          },
          select: venueCatalogItemSelect,
        })
        await writeAuditLogStrict(
          {
            ...auditActor(actor),
            tenantId,
            action: 'venue-catalog-item.created',
            targetType: 'VenueCatalogItem',
            targetId: created.id,
            afterState: { venueId, stableKey: created.stableKey, version: 1 },
          },
          tx,
        )
        return created
      }
      if (input.expectedVersion === undefined)
        throw new RecommendationActionError(
          'INVALID_INPUT',
          'Updating an item needs its current version',
        )
      const updated = await tx.venueCatalogItem.updateMany({
        where: {
          id: input.itemId,
          tenantId,
          venueId,
          version: input.expectedVersion,
          archivedAt: null,
        },
        data: { ...data, updatedBy: actor.id, version: { increment: 1 } },
      })
      if (updated.count === 0) {
        const existing = await tx.venueCatalogItem.findFirst({
          where: { id: input.itemId, tenantId, venueId },
          select: { id: true, archivedAt: true },
        })
        if (!existing || existing.archivedAt)
          throw new RecommendationActionError('NOT_FOUND', 'Catalog item not found')
        throw new RecommendationActionError(
          'CONFLICT',
          'This item changed in another session. Refresh and try again.',
        )
      }
      const row = await tx.venueCatalogItem.findFirstOrThrow({
        where: { id: input.itemId, tenantId, venueId },
        select: venueCatalogItemSelect,
      })
      await writeAuditLogStrict(
        {
          ...auditActor(actor),
          tenantId,
          action: 'venue-catalog-item.updated',
          targetType: 'VenueCatalogItem',
          targetId: row.id,
          beforeState: { version: input.expectedVersion },
          afterState: { venueId, version: row.version },
        },
        tx,
      )
      return row
    })
  } catch (error) {
    if (isUniqueViolation(error))
      throw new RecommendationActionError(
        'CONFLICT',
        'An item with this stable key already exists for the venue.',
      )
    throw error
  }
}

/** Archives an active item, or restores an archived one, at exactly expectedVersion. */
export async function setVenueCatalogItemArchivedAction(
  input: Readonly<{
    tenantId: string
    venueId: string
    itemId: string
    expectedVersion: number
    archived: boolean
    actor: RecommendationActor
  }>,
  client: RecommendationActionClient = db,
) {
  const { tenantId, venueId, actor } = input
  return client.$transaction(async (rawTx) => {
    const tx = rawTx as unknown as typeof db
    await requireVenue(tx, tenantId, venueId)
    const result = await tx.venueCatalogItem.updateMany({
      where: {
        id: input.itemId,
        tenantId,
        venueId,
        version: input.expectedVersion,
        archivedAt: input.archived ? null : { not: null },
      },
      data: {
        archivedAt: input.archived ? new Date() : null,
        updatedBy: actor.id,
        version: { increment: 1 },
      },
    })
    if (result.count === 0)
      throw new RecommendationActionError(
        'CONFLICT',
        input.archived
          ? 'The item was changed or is already archived.'
          : 'The item was changed or is not archived.',
      )
    await writeAuditLogStrict(
      {
        ...auditActor(actor),
        tenantId,
        action: input.archived ? 'venue-catalog-item.archived' : 'venue-catalog-item.restored',
        targetType: 'VenueCatalogItem',
        targetId: input.itemId,
        afterState: { venueId },
      },
      tx,
    )
    return { archived: input.archived, version: input.expectedVersion + 1 }
  })
}
