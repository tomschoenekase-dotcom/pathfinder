/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  setEnabled: vi.fn(),
  enqueue: vi.fn(),
  audit: vi.fn(),
}))

vi.mock('@pathfinder/jobs', () => ({ enqueueLiveDataPoll: mocks.enqueue }))

vi.mock('@pathfinder/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pathfinder/db')>()),
  createLiveDataConnectorAction: mocks.create,
  updateLiveDataConnectorAction: mocks.update,
  setLiveDataConnectorEnabledAction: mocks.setEnabled,
  writeAuditLogStrict: mocks.audit,
}))

import { OperatorCapability } from '@pathfinder/contracts/operator-mcp'
import { LiveDataConnectorActionError } from '@pathfinder/db'

import { OperatorStaleError } from '../proposals'
import { createOperatorRegistry } from '../registry'
import { venueLiveDataKind } from './venue-live-data'

const TENANT = 'tenant-a'
const VENUE = 'venue-a'
const FEED = 'feed-1'
const OP = '8a1f1c0e-2f87-4b5e-9d57-6a2b6d7a9d10'
const NOW = new Date('2026-12-05T12:00:00.000Z')
const UPDATED = '2026-12-05T11:00:00.000Z'

function fakeDb(handlers: Record<string, Record<string, (args: any) => unknown>> = {}) {
  return new Proxy(
    {},
    {
      get: (_t, model: string) =>
        new Proxy(
          {},
          {
            get: (_u, method: string) => async (args: any) =>
              (handlers[model]?.[method] ?? (() => (method === 'findMany' ? [] : null)))(args),
          },
        ),
    },
  ) as any
}

const grant = {
  grantId: 'grant-1',
  allTenants: false,
  tenantIds: [TENANT],
  capabilities: [...OperatorCapability.options],
} as any
const ctx = (database: any) => ({ database, grant, now: NOW }) as any
const apply = (database: any) =>
  ({
    ...ctx(database),
    actor: { type: 'HUMAN', id: 'user_owner', role: 'PLATFORM_ADMIN' },
    proposalId: 'p1',
    operationId: OP,
  }) as any

const mapping = {
  observedAt: { pointer: '/updated', format: 'iso8601' as const },
  fields: {
    homeScore: { pointer: '/home', type: 'integer' as const },
    awayScore: { pointer: '/away', type: 'integer' as const },
  },
}

const connector = {
  name: 'Home game',
  kind: 'sports_score' as const,
  provider: 'example_sports',
  resourceId: 'game-1',
  resourceLabel: 'Tonight',
  endpointUrl: 'https://feeds.example-sports.com/v1/game',
  mapping,
  pollIntervalSeconds: 60,
  freshnessBudgetSeconds: 180,
  timezone: 'America/Chicago',
}

const row = (overrides: Record<string, unknown> = {}) => ({
  id: FEED,
  name: connector.name,
  kind: 'SPORTS_SCORE',
  provider: connector.provider,
  resourceId: connector.resourceId,
  resourceLabel: connector.resourceLabel,
  endpointUrl: connector.endpointUrl,
  mapping,
  pollIntervalSeconds: 60,
  freshnessBudgetSeconds: 180,
  timezone: connector.timezone,
  state: 'DISABLED',
  updatedAt: new Date(UPDATED),
  ...overrides,
})

const venueDb = (feed: () => unknown = () => row()) =>
  fakeDb({
    tenant: { findUnique: () => ({ id: TENANT }) },
    venue: { findFirst: () => ({ id: VENUE }) },
    liveDataConnector: { findFirst: feed },
  })

const base = { tenantId: TENANT, venueId: VENUE, operationId: OP }
const stored = (args: unknown, before: unknown, after: unknown) =>
  ({
    id: 'p0',
    kind: 'venues.live-data',
    args,
    beforeSnapshot: before,
    afterSnapshot: after,
    result: null,
    targetTenantId: TENANT,
    targetVenueId: VENUE,
    targetRef: null,
  }) as any

beforeEach(() => {
  vi.clearAllMocks()
})

describe('registration', () => {
  it('registers the proposal tool and the read tool', () => {
    const registry = createOperatorRegistry()
    expect(registry.kinds.has('venues.propose_live_data')).toBe(true)
    expect(registry.listTools().some((tool) => tool.name === 'venues.get_live_data')).toBe(true)
  })
})

describe('input', () => {
  it('needs a complete connector to create and a version to change a feed', () => {
    expect(() => venueLiveDataKind.parse({ ...base, action: 'create' })).toThrow()
    expect(() =>
      venueLiveDataKind.parse({ ...base, action: 'enable', connectorId: FEED }),
    ).toThrow()
    expect(() =>
      venueLiveDataKind.parse({
        ...base,
        action: 'update',
        connectorId: FEED,
        expectedUpdatedAt: UPDATED,
        changes: {},
      }),
    ).toThrow()
    expect(() =>
      venueLiveDataKind.parse({
        ...base,
        action: 'create',
        connector: { ...connector, freshnessBudgetSeconds: 30 },
      }),
    ).toThrow()
  })
})

describe('venues.live-data', () => {
  it('refuses an endpoint the deployment will not fetch before recording anything', async () => {
    const args = venueLiveDataKind.parse({
      ...base,
      action: 'create',
      connector: { ...connector, endpointUrl: 'https://169.254.169.254/latest/meta-data/' },
    })
    await expect(venueLiveDataKind.authorize!(args, ctx(venueDb()))).rejects.toMatchObject({
      code: 'SOURCE_HOST_NOT_AUTHORIZED',
    })
  })

  it('hides a feed of another venue at authorization', async () => {
    const args = venueLiveDataKind.parse({
      ...base,
      action: 'enable',
      connectorId: FEED,
      expectedUpdatedAt: UPDATED,
    })
    await expect(
      venueLiveDataKind.authorize!(args, ctx(venueDb(() => null))),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('binds a change to the feed updatedAt', async () => {
    const args = venueLiveDataKind.parse({
      ...base,
      action: 'disable',
      connectorId: FEED,
      expectedUpdatedAt: UPDATED,
    })
    expect(await venueLiveDataKind.targetVersion(args, ctx(venueDb()))).toBe(UPDATED)
    expect(await venueLiveDataKind.currentVersion(args, ctx(venueDb()))).toBe(UPDATED)
  })

  it('creates a feed off through the canonical action with a checked endpoint', async () => {
    mocks.create.mockResolvedValue({ id: FEED })
    const outcome = await venueLiveDataKind.apply(
      venueLiveDataKind.parse({ ...base, action: 'create', connector }),
      apply(venueDb()),
    )
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({
      tenantId: TENANT,
      venueId: VENUE,
      fields: {
        resourceId: 'game-1',
        endpoint: { url: connector.endpointUrl, host: 'feeds.example-sports.com' },
      },
      actor: { id: 'user_owner' },
    })
    expect(outcome.result).toMatchObject({ connectorId: FEED, enabled: false })
  })

  it('turns a moved feed into a stale rejection and a bad mapping into a classified refusal', async () => {
    const args = venueLiveDataKind.parse({
      ...base,
      action: 'enable',
      connectorId: FEED,
      expectedUpdatedAt: UPDATED,
    })
    mocks.setEnabled.mockRejectedValueOnce(new LiveDataConnectorActionError('STALE', 'moved'))
    await expect(venueLiveDataKind.apply(args, apply(venueDb()))).rejects.toBeInstanceOf(
      OperatorStaleError,
    )
    mocks.create.mockRejectedValueOnce(
      new LiveDataConnectorActionError('INVALID_INPUT', 'Live data connector limit reached.'),
    )
    await expect(
      venueLiveDataKind.apply(
        venueLiveDataKind.parse({ ...base, action: 'create', connector }),
        apply(venueDb()),
      ),
    ).rejects.toMatchObject({ code: 'LIVE_DATA_INVALID' })
  })

  it('reverts a new feed by keeping it off at the version it created', async () => {
    mocks.setEnabled.mockResolvedValue({ id: FEED, enabled: false })
    const after = { connectorId: FEED, enabled: false, updatedAt: UPDATED }
    await venueLiveDataKind.revert!(
      stored({ ...base, action: 'create', connector }, null, after),
      apply(venueDb()),
    )
    expect(mocks.setEnabled.mock.calls[0]![0]).toMatchObject({
      connectorId: FEED,
      enabled: false,
      expectedUpdatedAt: new Date(UPDATED),
    })
  })

  it('reverts enable by turning the feed off again', async () => {
    mocks.setEnabled.mockResolvedValue({ id: FEED, enabled: false })
    await venueLiveDataKind.revert!(
      stored(
        { ...base, action: 'enable', connectorId: FEED, expectedUpdatedAt: UPDATED },
        { connectorId: FEED, enabled: false, updatedAt: '2026-12-05T10:00:00.000Z' },
        { connectorId: FEED, enabled: true, updatedAt: UPDATED },
      ),
      apply(venueDb()),
    )
    expect(mocks.setEnabled.mock.calls[0]![0]).toMatchObject({ enabled: false })
  })

  it('reverts an update by restoring only the fields it changed', async () => {
    mocks.update.mockResolvedValue({ id: FEED, observationCleared: false })
    const before = {
      connectorId: FEED,
      ...connector,
      name: 'Old name',
      enabled: true,
      updatedAt: '2026-12-05T10:00:00.000Z',
    }
    await venueLiveDataKind.revert!(
      stored(
        {
          ...base,
          action: 'update',
          connectorId: FEED,
          expectedUpdatedAt: before.updatedAt,
          changes: { name: 'Home game', pollIntervalSeconds: 90 },
        },
        before,
        { ...before, name: 'Home game', pollIntervalSeconds: 90, updatedAt: UPDATED },
      ),
      apply(venueDb()),
    )
    const call = mocks.update.mock.calls[0]![0]
    expect(call.expectedUpdatedAt).toEqual(new Date(UPDATED))
    expect(call.changes).toEqual({ name: 'Old name', pollIntervalSeconds: 60 })
  })

  it('queues a test fetch without a version and records who asked', async () => {
    const args = venueLiveDataKind.parse({ ...base, action: 'test', connectorId: FEED })
    expect(await venueLiveDataKind.targetVersion(args, ctx(venueDb()))).toBeNull()
    const outcome = await venueLiveDataKind.apply(
      args,
      apply(venueDb(() => ({ ...row(), lastTestAt: null, venueId: VENUE }))),
    )
    expect(mocks.enqueue.mock.calls[0]![0]).toEqual({
      tenantId: TENANT,
      venueId: VENUE,
      connectorId: FEED,
      mode: 'test',
    })
    expect(mocks.audit.mock.calls[0]![0]).toMatchObject({
      action: 'live-data-connector.test-requested',
      actorId: 'user_owner',
    })
    expect(outcome.result).toMatchObject({ testQueued: true })
  })

  it('refuses a test inside the cooldown and has nothing to revert', async () => {
    const args = venueLiveDataKind.parse({ ...base, action: 'test', connectorId: FEED })
    await expect(
      venueLiveDataKind.apply(
        args,
        apply(
          venueDb(() => ({
            ...row(),
            lastTestAt: new Date(NOW.getTime() - 5_000),
            venueId: VENUE,
          })),
        ),
      ),
    ).rejects.toMatchObject({ code: 'LIVE_DATA_INVALID' })
    expect(mocks.enqueue).not.toHaveBeenCalled()
    await expect(
      venueLiveDataKind.revert!(
        stored({ ...base, action: 'test', connectorId: FEED }, null, {
          connectorId: FEED,
          enabled: false,
          updatedAt: UPDATED,
        }),
        apply(venueDb()),
      ),
    ).rejects.toMatchObject({ code: 'LIVE_DATA_INVALID' })
  })
})
