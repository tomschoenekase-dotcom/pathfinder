import type { LiveDataKind, LiveDataMapping } from '@pathfinder/contracts/live-data'
import type { JsonValue } from '@pathfinder/contracts/mcp-v0'
import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'
import {
  createLiveDataConnectorAction,
  LIVE_DATA_ENUM_TO_KIND,
  LiveDataConnectorActionError,
  setLiveDataConnectorEnabledAction,
  updateLiveDataConnectorAction,
  type LiveDataConnectorChanges,
} from '@pathfinder/db'

import {
  checkedLiveDataEndpoint,
  LiveDataTestCooldownError,
  requestLiveDataConnectorTest,
} from '../../lib/live-data-connectors'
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
 * Operator writes for a venue's live data feeds, through the same canonical actions as the
 * dashboard. Every change is revertible: an update restores the recorded fields, enable and
 * disable undo each other, and a new feed (always created off) is kept off. Feeds are never
 * deleted here.
 */

const input = OPERATOR_MCP_INPUTS['venues.propose_live_data']
type LiveDataArgs = ReturnType<typeof input.parse>

/** A feed that can never apply as written (bad mapping, limit reached, reserved provider). */
export class LiveDataInputError extends Error {
  readonly code = 'LIVE_DATA_INVALID'
}

const actorOf = (context: OperatorApplyContext) => ({ id: context.actor.id, role: 'OWNER' })

async function guard<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    if (error instanceof LiveDataConnectorActionError) {
      if (error.code === 'NOT_FOUND') throw new OperatorNotFoundError()
      if (error.code === 'STALE') throw new OperatorStaleError(error.message)
      throw new LiveDataInputError(error.message)
    }
    if (error instanceof LiveDataTestCooldownError) throw new LiveDataInputError(error.message)
    throw error
  }
}

/** The editable state of one feed: what a revert restores, plus its version. */
type FeedState = {
  connectorId: string
  name: string
  kind: LiveDataKind
  provider: string
  resourceId: string
  resourceLabel: string
  endpointUrl: string
  mapping: LiveDataMapping
  pollIntervalSeconds: number
  freshnessBudgetSeconds: number
  timezone: string
  enabled: boolean
  updatedAt: string
}

async function readFeed(
  database: OperatorDatabase,
  tenantId: string,
  venueId: string,
  connectorId: string,
): Promise<FeedState | null> {
  const row = await database.liveDataConnector.findFirst({
    where: { id: connectorId, tenantId, venueId, provider: { not: 'source_connection_v1' } },
    select: {
      id: true,
      name: true,
      kind: true,
      provider: true,
      resourceId: true,
      resourceLabel: true,
      endpointUrl: true,
      mapping: true,
      pollIntervalSeconds: true,
      freshnessBudgetSeconds: true,
      timezone: true,
      state: true,
      updatedAt: true,
    },
  })
  if (!row) return null
  return {
    connectorId: row.id,
    name: row.name,
    kind: LIVE_DATA_ENUM_TO_KIND[row.kind],
    provider: row.provider,
    resourceId: row.resourceId,
    resourceLabel: row.resourceLabel,
    endpointUrl: row.endpointUrl,
    mapping: row.mapping as LiveDataMapping,
    pollIntervalSeconds: row.pollIntervalSeconds,
    freshnessBudgetSeconds: row.freshnessBudgetSeconds,
    timezone: row.timezone,
    enabled: row.state === 'ACTIVE',
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function feedOutcome(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  connectorId: string,
  extra: Record<string, JsonValue> = {},
) {
  const after = await readFeed(context.database, tenantId, venueId, connectorId)
  if (!after) throw new OperatorNotFoundError()
  return {
    result: {
      venueId,
      connectorId,
      enabled: after.enabled,
      updatedAt: after.updatedAt,
      ...extra,
    },
    after: after as unknown as JsonValue,
  }
}

type FeedChanges = NonNullable<LiveDataArgs['changes']>

function actionChanges(changes: FeedChanges): LiveDataConnectorChanges {
  const { endpointUrl, ...rest } = changes
  return {
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
    ...(endpointUrl !== undefined ? { endpoint: checkedLiveDataEndpoint(endpointUrl) } : {}),
  }
}

async function updateFeed(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  connectorId: string,
  expectedUpdatedAt: string,
  changes: FeedChanges,
) {
  const result = await guard(() =>
    updateLiveDataConnectorAction(
      {
        tenantId,
        venueId,
        connectorId,
        expectedUpdatedAt: new Date(expectedUpdatedAt),
        changes: actionChanges(changes),
        actor: actorOf(context),
      },
      context.database,
    ),
  )
  return feedOutcome(context, tenantId, venueId, connectorId, {
    storedValueCleared: result.observationCleared,
  })
}

async function setFeedEnabled(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  connectorId: string,
  expectedUpdatedAt: string,
  enabled: boolean,
) {
  await guard(() =>
    setLiveDataConnectorEnabledAction(
      {
        tenantId,
        venueId,
        connectorId,
        expectedUpdatedAt: new Date(expectedUpdatedAt),
        enabled,
        actor: actorOf(context),
      },
      context.database,
    ),
  )
  return feedOutcome(context, tenantId, venueId, connectorId)
}

function describeLines(args: LiveDataArgs): string[] {
  if (args.action === 'create' && args.connector) {
    const connector = args.connector
    return [
      `${connector.name} (${connector.kind}) for ${connector.resourceLabel}`,
      `endpoint → ${connector.endpointUrl}`,
      `fields → ${Object.keys(connector.mapping.fields).join(', ')}`,
      `poll every ${connector.pollIntervalSeconds}s, stale after ${connector.freshnessBudgetSeconds}s`,
      'created off: nothing is fetched until it is turned on',
    ]
  }
  if (args.action === 'update' && args.changes)
    return [
      `feed ${args.connectorId}`,
      ...Object.entries(args.changes).map(([key, value]) =>
        key === 'mapping'
          ? `mapping → ${Object.keys((value as LiveDataMapping).fields).join(', ')} (stored value cleared)`
          : `${key} → ${JSON.stringify(value)}`,
      ),
    ]
  return [`feed ${args.connectorId}`]
}

export const venueLiveDataKind: OperatorProposalKind<LiveDataArgs> = {
  kind: 'venues.live-data',
  tool: 'venues.propose_live_data',
  capability: 'venues:propose',
  parse: (raw) => input.parse(raw),
  target: (args) => ({ tenantId: args.tenantId, venueId: args.venueId }),
  authorize: async (args, context: OperatorKindContext) => {
    await assertVenueInGrant(context.grant, args.tenantId, args.venueId, context.database)
    // Refuse an endpoint this deployment will never fetch before a proposal is recorded.
    const endpointUrl = args.connector?.endpointUrl ?? args.changes?.endpointUrl
    if (endpointUrl !== undefined) checkedLiveDataEndpoint(endpointUrl)
    if (
      args.connectorId !== undefined &&
      !(await readFeed(context.database, args.tenantId, args.venueId, args.connectorId))
    )
      throw new OperatorNotFoundError()
  },
  targetVersion: async (args) => args.expectedUpdatedAt ?? null,
  currentVersion: async (args, context) => {
    if (args.connectorId === undefined) return null
    const feed = await readFeed(context.database, args.tenantId, args.venueId, args.connectorId)
    return feed?.updatedAt ?? null
  },
  describe: (args) => ({
    title: {
      create: 'Add live data feed',
      update: 'Change live data feed',
      enable: 'Turn on live data feed (starts fetching)',
      disable: 'Turn off live data feed (visitors stop seeing it)',
      test: 'Test-fetch live data feed (nothing changes for visitors)',
    }[args.action],
    lines: describeLines(args),
  }),
  snapshot: async (args, context) =>
    (args.connectorId === undefined
      ? null
      : await readFeed(
          context.database,
          args.tenantId,
          args.venueId,
          args.connectorId,
        )) as unknown as JsonValue,
  apply: async (args, context) => {
    const { tenantId, venueId } = args
    if (args.action === 'create') {
      const { endpointUrl, ...fields } = args.connector!
      const created = await guard(() =>
        createLiveDataConnectorAction(
          {
            tenantId,
            venueId,
            fields: { ...fields, endpoint: checkedLiveDataEndpoint(endpointUrl) },
            actor: actorOf(context),
          },
          context.database,
        ),
      )
      return feedOutcome(context, tenantId, venueId, created.id)
    }
    const connectorId = args.connectorId!
    if (args.action === 'test') {
      await guard(() =>
        requestLiveDataConnectorTest(context.database, {
          tenantId,
          venueId,
          connectorId,
          actor: actorOf(context),
          now: context.now,
        }),
      )
      return feedOutcome(context, tenantId, venueId, connectorId, {
        testQueued: true,
        next: 'Read venues.get_live_data in a few seconds; lastTest shows the outcome.',
      })
    }
    const expectedUpdatedAt = args.expectedUpdatedAt!
    if (args.action === 'update')
      return updateFeed(context, tenantId, venueId, connectorId, expectedUpdatedAt, args.changes!)
    return setFeedEnabled(
      context,
      tenantId,
      venueId,
      connectorId,
      expectedUpdatedAt,
      args.action === 'enable',
    )
  },
  /** Always at the version this proposal left, so a later change makes the revert stale. */
  revert: async (original: StoredOperatorProposal, context) => {
    const before = original.beforeSnapshot as FeedState | null
    const after = original.afterSnapshot as FeedState | null
    const tenantId = original.targetTenantId
    const venueId = original.targetVenueId
    if (!after || !tenantId || !venueId)
      throw new OperatorStaleError('The original snapshot is incomplete.')
    if (input.parse(original.args).action === 'test')
      throw new LiveDataInputError('A test fetch changed nothing, so there is nothing to revert.')
    if (!before || before.enabled !== after.enabled)
      return setFeedEnabled(
        context,
        tenantId,
        venueId,
        after.connectorId,
        after.updatedAt,
        before?.enabled ?? false,
      )
    // Restore exactly the fields this proposal changed, so an unchanged mapping keeps its value.
    const changed = Object.keys(input.parse(original.args).changes ?? {}) as (keyof FeedChanges)[]
    const restore = Object.fromEntries(
      changed.map((key) => [key, before[key as keyof FeedState]]),
    ) as FeedChanges
    return updateFeed(context, tenantId, venueId, after.connectorId, after.updatedAt, restore)
  },
}
