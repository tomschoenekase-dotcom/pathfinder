import {
  buildLiveDataResult,
  checkLiveDataEndpoint,
  LIVE_DATA_LIMITS,
  LIVE_DATA_SOURCE_CONNECTION_PROVIDER,
  isLiveDataHostAllowed,
  parseLiveDataHostAllowlist,
} from '@pathfinder/contracts/live-data'
import {
  LIVE_DATA_ENUM_TO_KIND,
  LiveDataConnectorActionError,
  writeAuditLogStrict,
  type LiveDataEndpoint,
} from '@pathfinder/db'
import { enqueueLiveDataPoll } from '@pathfinder/jobs'

/**
 * Live-data connector reads and the endpoint check shared by the dashboard router and the
 * operator MCP. Writes go through the canonical db actions.
 */

export const liveDataConnectorSelect = {
  id: true,
  venueId: true,
  name: true,
  kind: true,
  provider: true,
  resourceId: true,
  resourceLabel: true,
  endpointUrl: true,
  endpointHost: true,
  mapping: true,
  pollIntervalSeconds: true,
  freshnessBudgetSeconds: true,
  timezone: true,
  state: true,
  lastAttemptAt: true,
  lastSuccessAt: true,
  lastErrorCategory: true,
  lastErrorAt: true,
  consecutiveFailures: true,
  lastTestAt: true,
  lastTestOutcome: true,
  lastTestErrorCategory: true,
  lastTestPreview: true,
  updatedAt: true,
  observation: {
    select: {
      values: true,
      observedAt: true,
      fetchedAt: true,
      timestampBasis: true,
      conflicts: true,
    },
  },
} as const

export type LiveDataConnectorRow = {
  id: string
  venueId: string
  name: string
  kind: keyof typeof LIVE_DATA_ENUM_TO_KIND
  provider: string
  resourceId: string
  resourceLabel: string
  endpointUrl: string
  endpointHost: string
  mapping: unknown
  pollIntervalSeconds: number
  freshnessBudgetSeconds: number
  timezone: string
  state: 'ACTIVE' | 'DISABLED'
  lastAttemptAt: Date | null
  lastSuccessAt: Date | null
  lastErrorCategory: string | null
  lastErrorAt: Date | null
  consecutiveFailures: number
  lastTestAt: Date | null
  lastTestOutcome: string | null
  lastTestErrorCategory: string | null
  lastTestPreview: unknown
  updatedAt: Date
  observation: {
    values: unknown
    observedAt: Date | null
    fetchedAt: Date
    timestampBasis: string
    conflicts: unknown
  } | null
}

/** Operator-facing projection. No secret exists to leak: connectors store no credentials. */
export function liveDataConnectorDto(row: LiveDataConnectorRow, now: Date) {
  const result = buildLiveDataResult({
    connector: {
      venueId: row.venueId,
      resourceId: row.resourceId,
      resourceLabel: row.resourceLabel,
      provider: row.provider,
      kind: LIVE_DATA_ENUM_TO_KIND[row.kind],
      timezone: row.timezone,
      freshnessBudgetSeconds: row.freshnessBudgetSeconds,
      lastErrorCategory: row.lastErrorCategory,
      consecutiveFailures: row.consecutiveFailures,
    },
    observation: row.observation,
    now,
  })
  return {
    id: row.id,
    venueId: row.venueId,
    name: row.name,
    kind: LIVE_DATA_ENUM_TO_KIND[row.kind],
    provider: row.provider,
    resourceId: row.resourceId,
    resourceLabel: row.resourceLabel,
    endpointUrl: row.endpointUrl,
    endpointHost: row.endpointHost,
    mapping: row.mapping,
    pollIntervalSeconds: row.pollIntervalSeconds,
    freshnessBudgetSeconds: row.freshnessBudgetSeconds,
    timezone: row.timezone,
    enabled: row.state === 'ACTIVE',
    lastAttemptAt: row.lastAttemptAt,
    lastSuccessAt: row.lastSuccessAt,
    lastErrorCategory: row.lastErrorCategory,
    lastErrorAt: row.lastErrorAt,
    consecutiveFailures: row.consecutiveFailures,
    lastTest: row.lastTestAt
      ? {
          at: row.lastTestAt,
          outcome: row.lastTestOutcome,
          errorCategory: row.lastTestErrorCategory,
          preview: row.lastTestPreview,
        }
      : null,
    liveState: result.state,
    liveValues: result.values,
    observedAt: result.observedAt,
    fetchedAt: result.fetchedAt,
    updatedAt: row.updatedAt,
  }
}

/** An endpoint this deployment will not fetch; the message says why. */
export class LiveDataEndpointError extends Error {
  readonly code = 'SOURCE_HOST_NOT_AUTHORIZED'
}

/** Normalizes the URL and checks it against the platform live-data host allowlist. */
export function checkedLiveDataEndpoint(rawUrl: string): LiveDataEndpoint {
  const check = checkLiveDataEndpoint(rawUrl)
  if (!check.ok) throw new LiveDataEndpointError(check.message)
  const allowed = isLiveDataHostAllowed(
    check.host,
    parseLiveDataHostAllowlist(process.env.LIVE_DATA_ALLOWED_HOSTS),
    { production: process.env.NODE_ENV === 'production' },
  )
  if (!allowed)
    throw new LiveDataEndpointError(
      'This host is not on the platform live-data allowlist. Ask Torchiko to approve it.',
    )
  return { url: check.url.toString(), host: check.host }
}

/** A test fetch was requested again within the cooldown; nothing was queued. */
export class LiveDataTestCooldownError extends Error {
  readonly code = 'LIVE_DATA_TEST_COOLDOWN'
  constructor() {
    super(`Wait ${LIVE_DATA_LIMITS.testCooldownSeconds} seconds between tests.`)
  }
}

type TestClient = Parameters<typeof writeAuditLogStrict>[1] & {
  liveDataConnector: {
    findFirst: (args: {
      where: { id: string; tenantId: string; venueId?: string }
      select: { id: true; venueId: true; lastTestAt: true; provider: true }
    }) => Promise<{
      id: string
      venueId: string
      lastTestAt: Date | null
      provider: string
    } | null>
  }
}

/**
 * Queues one worker-side test fetch. The result lands on the connector as lastTest (never in a
 * visitor answer) and works whether the feed is on or off, so a feed can be checked before it is
 * enabled. Shared by the dashboard and the operator MCP.
 */
export async function requestLiveDataConnectorTest(
  client: TestClient,
  input: Readonly<{
    tenantId: string
    connectorId: string
    venueId?: string
    actor: Readonly<{ id: string; role: string }>
    now: Date
  }>,
) {
  const existing = await client.liveDataConnector.findFirst({
    where: {
      id: input.connectorId,
      tenantId: input.tenantId,
      ...(input.venueId !== undefined ? { venueId: input.venueId } : {}),
    },
    select: { id: true, venueId: true, lastTestAt: true, provider: true },
  })
  if (!existing) throw new LiveDataConnectorActionError('NOT_FOUND', 'Connector not found.')
  if (existing.provider === LIVE_DATA_SOURCE_CONNECTION_PROVIDER)
    throw new LiveDataConnectorActionError(
      'FORBIDDEN',
      'Use source connection preview to test this source.',
    )
  if (
    existing.lastTestAt &&
    input.now.getTime() - existing.lastTestAt.getTime() <
      LIVE_DATA_LIMITS.testCooldownSeconds * 1000
  )
    throw new LiveDataTestCooldownError()
  await writeAuditLogStrict(
    {
      tenantId: input.tenantId,
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: 'live-data-connector.test-requested',
      targetType: 'LiveDataConnector',
      targetId: existing.id,
      afterState: { venueId: existing.venueId },
    },
    client,
  )
  await enqueueLiveDataPoll(
    {
      tenantId: input.tenantId,
      venueId: existing.venueId,
      connectorId: existing.id,
      mode: 'test',
    },
    input.now,
  )
  return { id: existing.id, venueId: existing.venueId, queued: true as const }
}
