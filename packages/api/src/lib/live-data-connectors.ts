import {
  buildLiveDataResult,
  checkLiveDataEndpoint,
  isLiveDataHostAllowed,
  parseLiveDataHostAllowlist,
} from '@pathfinder/contracts/live-data'
import { LIVE_DATA_ENUM_TO_KIND, type LiveDataEndpoint } from '@pathfinder/db'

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
