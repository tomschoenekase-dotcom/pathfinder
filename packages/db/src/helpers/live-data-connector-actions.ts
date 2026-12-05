import {
  LIVE_DATA_LIMITS,
  LIVE_DATA_SOURCE_CONNECTION_PROVIDER,
  validateMappingForKind,
  type LiveDataKind,
  type LiveDataMapping,
} from '@pathfinder/contracts/live-data'

import { db } from '../client'
import { writeAuditLogStrict } from './audit'
import { lockVenueContentMutation } from './venue-content-lock'

/**
 * Canonical writes for a venue's live-data connectors (scores, ride status, generic JSON feeds).
 * The dashboard and the operator MCP both call these, so limits, validation, invalidation and
 * audit stay in one place. Connectors store no credentials. The endpoint must already have passed
 * the deployment's host allowlist, which the caller checks because it depends on the environment.
 */

export type LiveDataConnectorActor = Readonly<{ id: string; role: string }>
export type LiveDataConnectorActionClient = Pick<typeof db, '$transaction'>

export class LiveDataConnectorActionError extends Error {
  constructor(
    /** STALE: the connector changed since the caller read it. CONFLICT: a duplicate resource. */
    readonly code: 'NOT_FOUND' | 'CONFLICT' | 'STALE' | 'INVALID_INPUT' | 'FORBIDDEN',
    message: string,
  ) {
    super(message)
    this.name = 'LiveDataConnectorActionError'
  }
}

export const LIVE_DATA_KIND_TO_ENUM = {
  sports_score: 'SPORTS_SCORE',
  ride_status: 'RIDE_STATUS',
  generic_json: 'GENERIC_JSON',
} as const satisfies Record<LiveDataKind, string>

export const LIVE_DATA_ENUM_TO_KIND = {
  SPORTS_SCORE: 'sports_score',
  RIDE_STATUS: 'ride_status',
  GENERIC_JSON: 'generic_json',
} as const satisfies Record<string, LiveDataKind>

/** A checked endpoint: the normalized URL and the host that passed the allowlist. */
export type LiveDataEndpoint = Readonly<{ url: string; host: string }>

export type LiveDataConnectorCreate = Readonly<{
  name: string
  kind: LiveDataKind
  provider: string
  resourceId: string
  resourceLabel: string
  endpoint: LiveDataEndpoint
  mapping: LiveDataMapping
  pollIntervalSeconds: number
  freshnessBudgetSeconds: number
  timezone: string
}>

export type LiveDataConnectorChanges = Readonly<{
  name?: string
  provider?: string
  resourceLabel?: string
  endpoint?: LiveDataEndpoint
  mapping?: LiveDataMapping
  pollIntervalSeconds?: number
  freshnessBudgetSeconds?: number
  timezone?: string
}>

function auditActor(actor: LiveDataConnectorActor) {
  return { actorId: actor.id, actorRole: actor.role }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    Boolean(error) && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002'
  )
}

function assertProvider(provider: string | undefined) {
  if (provider === LIVE_DATA_SOURCE_CONNECTION_PROVIDER)
    throw new LiveDataConnectorActionError(
      'INVALID_INPUT',
      'Use source connection review for this provider.',
    )
}

function assertMapping(kind: LiveDataKind, mapping: LiveDataMapping) {
  const problems = validateMappingForKind(kind, mapping)
  if (problems.length > 0)
    throw new LiveDataConnectorActionError('INVALID_INPUT', problems.join('; '))
}

function assertBudget(pollIntervalSeconds: number, freshnessBudgetSeconds: number) {
  if (freshnessBudgetSeconds < pollIntervalSeconds)
    throw new LiveDataConnectorActionError(
      'INVALID_INPUT',
      'The freshness budget must be at least the poll interval.',
    )
}

/** Reads a connector this action may change; reviewed source connections are refused. */
async function requireConnector(
  tx: Pick<typeof db, 'liveDataConnector'>,
  tenantId: string,
  connectorId: string,
  venueId: string | undefined,
  expectedUpdatedAt: Date | undefined,
) {
  const existing = await tx.liveDataConnector.findFirst({
    where: { id: connectorId, tenantId, ...(venueId !== undefined ? { venueId } : {}) },
    select: {
      id: true,
      venueId: true,
      provider: true,
      kind: true,
      state: true,
      endpointUrl: true,
      pollIntervalSeconds: true,
      freshnessBudgetSeconds: true,
      updatedAt: true,
    },
  })
  if (!existing) throw new LiveDataConnectorActionError('NOT_FOUND', 'Connector not found.')
  if (existing.provider === LIVE_DATA_SOURCE_CONNECTION_PROVIDER)
    throw new LiveDataConnectorActionError(
      'FORBIDDEN',
      'Use source connection review to change this source.',
    )
  if (expectedUpdatedAt && existing.updatedAt.getTime() !== expectedUpdatedAt.getTime())
    throw new LiveDataConnectorActionError(
      'STALE',
      'The connector changed since it was read; read it again.',
    )
  return existing
}

/** Creates a connector DISABLED: nothing is fetched until someone enables it. */
export async function createLiveDataConnectorAction(
  input: Readonly<{
    tenantId: string
    venueId: string
    fields: LiveDataConnectorCreate
    actor: LiveDataConnectorActor
  }>,
  client: LiveDataConnectorActionClient = db,
) {
  const { tenantId, venueId, fields } = input
  assertProvider(fields.provider)
  assertMapping(fields.kind, fields.mapping)
  assertBudget(fields.pollIntervalSeconds, fields.freshnessBudgetSeconds)
  try {
    return await client.$transaction(async (tx) => {
      const venue = await tx.venue.findFirst({
        where: { id: venueId, tenantId },
        select: { id: true },
      })
      if (!venue) throw new LiveDataConnectorActionError('NOT_FOUND', 'Venue not found.')
      await lockVenueContentMutation(tx, { tenantId, venueId: 'live-data-connector-capacity' })
      const [venueCount, tenantCount] = await Promise.all([
        tx.liveDataConnector.count({ where: { tenantId, venueId } }),
        tx.liveDataConnector.count({ where: { tenantId } }),
      ])
      if (
        venueCount >= LIVE_DATA_LIMITS.maxConnectorsPerVenue ||
        tenantCount >= LIVE_DATA_LIMITS.maxConnectorsPerTenant
      )
        throw new LiveDataConnectorActionError(
          'INVALID_INPUT',
          'Live data connector limit reached.',
        )
      const created = await tx.liveDataConnector.create({
        data: {
          tenantId,
          venueId,
          name: fields.name,
          kind: LIVE_DATA_KIND_TO_ENUM[fields.kind],
          provider: fields.provider,
          resourceId: fields.resourceId,
          resourceLabel: fields.resourceLabel,
          endpointUrl: fields.endpoint.url,
          endpointHost: fields.endpoint.host,
          mapping: fields.mapping,
          pollIntervalSeconds: fields.pollIntervalSeconds,
          freshnessBudgetSeconds: fields.freshnessBudgetSeconds,
          timezone: fields.timezone,
          state: 'DISABLED',
          createdBy: input.actor.id,
          updatedBy: input.actor.id,
        },
        select: { id: true },
      })
      await writeAuditLogStrict(
        {
          tenantId,
          ...auditActor(input.actor),
          action: 'live-data-connector.created',
          targetType: 'LiveDataConnector',
          targetId: created.id,
          afterState: {
            venueId,
            kind: fields.kind,
            provider: fields.provider,
            resourceId: fields.resourceId,
            endpointHost: fields.endpoint.host,
            pollIntervalSeconds: fields.pollIntervalSeconds,
            freshnessBudgetSeconds: fields.freshnessBudgetSeconds,
            enabled: false,
          },
        },
        tx,
      )
      return { id: created.id }
    })
  } catch (error) {
    if (isUniqueViolation(error))
      throw new LiveDataConnectorActionError(
        'CONFLICT',
        'A connector for this resource already exists at this venue.',
      )
    throw error
  }
}

/**
 * Changes a connector's fields. A new mapping or endpoint changes what a stored value means, so it
 * clears the stored observation until the next poll.
 */
export async function updateLiveDataConnectorAction(
  input: Readonly<{
    tenantId: string
    connectorId: string
    venueId?: string
    expectedUpdatedAt?: Date
    changes: LiveDataConnectorChanges
    actor: LiveDataConnectorActor
  }>,
  client: LiveDataConnectorActionClient = db,
) {
  const { tenantId, changes } = input
  assertProvider(changes.provider)
  return client.$transaction(async (tx) => {
    const existing = await requireConnector(
      tx,
      tenantId,
      input.connectorId,
      input.venueId,
      input.expectedUpdatedAt,
    )
    if (changes.mapping) assertMapping(LIVE_DATA_ENUM_TO_KIND[existing.kind], changes.mapping)
    const pollIntervalSeconds = changes.pollIntervalSeconds ?? existing.pollIntervalSeconds
    const freshnessBudgetSeconds = changes.freshnessBudgetSeconds ?? existing.freshnessBudgetSeconds
    assertBudget(pollIntervalSeconds, freshnessBudgetSeconds)
    const invalidatesObservation =
      changes.mapping !== undefined ||
      (changes.endpoint !== undefined && changes.endpoint.url !== existing.endpointUrl)

    await tx.liveDataConnector.updateMany({
      where: { id: existing.id, tenantId },
      data: {
        ...(changes.name !== undefined ? { name: changes.name } : {}),
        ...(changes.provider !== undefined ? { provider: changes.provider } : {}),
        ...(changes.resourceLabel !== undefined ? { resourceLabel: changes.resourceLabel } : {}),
        ...(changes.endpoint
          ? { endpointUrl: changes.endpoint.url, endpointHost: changes.endpoint.host }
          : {}),
        ...(changes.mapping !== undefined ? { mapping: changes.mapping } : {}),
        pollIntervalSeconds,
        freshnessBudgetSeconds,
        ...(changes.timezone !== undefined ? { timezone: changes.timezone } : {}),
        ...(invalidatesObservation
          ? { nextPollAt: null, consecutiveFailures: 0, lastErrorCategory: null }
          : {}),
        updatedBy: input.actor.id,
      },
    })
    if (invalidatesObservation) {
      await tx.liveDataObservation.deleteMany({ where: { connectorId: existing.id, tenantId } })
    }
    await writeAuditLogStrict(
      {
        tenantId,
        ...auditActor(input.actor),
        action: 'live-data-connector.updated',
        targetType: 'LiveDataConnector',
        targetId: existing.id,
        afterState: {
          venueId: existing.venueId,
          changed: Object.keys(changes).map((key) => (key === 'endpoint' ? 'endpointUrl' : key)),
          ...(changes.endpoint ? { endpointHost: changes.endpoint.host } : {}),
          observationCleared: invalidatesObservation,
        },
      },
      tx,
    )
    return { id: existing.id, observationCleared: invalidatesObservation }
  })
}

/** Enabling starts scheduled fetches; disabling stops them and removes the feed from answers. */
export async function setLiveDataConnectorEnabledAction(
  input: Readonly<{
    tenantId: string
    connectorId: string
    venueId?: string
    expectedUpdatedAt?: Date
    enabled: boolean
    actor: LiveDataConnectorActor
  }>,
  client: LiveDataConnectorActionClient = db,
) {
  const { tenantId, enabled } = input
  return client.$transaction(async (tx) => {
    const existing = await requireConnector(
      tx,
      tenantId,
      input.connectorId,
      input.venueId,
      input.expectedUpdatedAt,
    )
    await tx.liveDataConnector.updateMany({
      where: { id: existing.id, tenantId },
      data: enabled
        ? {
            state: 'ACTIVE',
            nextPollAt: null,
            consecutiveFailures: 0,
            lastErrorCategory: null,
            updatedBy: input.actor.id,
          }
        : { state: 'DISABLED', nextPollAt: null, updatedBy: input.actor.id },
    })
    await writeAuditLogStrict(
      {
        tenantId,
        ...auditActor(input.actor),
        action: enabled ? 'live-data-connector.enabled' : 'live-data-connector.disabled',
        targetType: 'LiveDataConnector',
        targetId: existing.id,
        beforeState: { enabled: existing.state === 'ACTIVE' },
        afterState: { venueId: existing.venueId, enabled },
      },
      tx,
    )
    return { id: existing.id, enabled }
  })
}
