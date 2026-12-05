/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  upsertPolicy: vi.fn(),
  setPriority: vi.fn(),
  saveItem: vi.fn(),
  archiveItem: vi.fn(),
}))

vi.mock('@pathfinder/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pathfinder/db')>()),
  upsertVenueRecommendationPolicyAction: mocks.upsertPolicy,
  setVenueCatalogItemPriorityAction: mocks.setPriority,
  saveVenueCatalogItemAction: mocks.saveItem,
  setVenueCatalogItemArchivedAction: mocks.archiveItem,
}))

import { OperatorCapability } from '@pathfinder/contracts/operator-mcp'
import { RecommendationActionError } from '@pathfinder/db'

import { OperatorStaleError } from '../proposals'
import { createOperatorRegistry } from '../registry'
import {
  venueCatalogItemKind,
  venueCatalogPriorityKind,
  venueRecommendationPolicyKind,
} from './venue-recommendations'

const TENANT = 'tenant-a'
const VENUE = 'venue-a'
const OP = '8a1f1c0e-2f87-4b5e-9d57-6a2b6d7a9d10'
const NOW = new Date('2026-12-05T12:00:00.000Z')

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

const policyRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'pol-1',
  venueId: VENUE,
  version: 2,
  enabled: true,
  maxBoost: 3,
  maxUnsolicitedPerSession: 1,
  factMaxAgeDays: 30,
  availabilityMaxAgeHours: 24,
  expiresAt: null,
  ownerUserId: 'user_owner',
  ownerLabel: 'Front desk',
  updatedAt: NOW,
  ...overrides,
})

const policyArgs = {
  tenantId: TENANT,
  venueId: VENUE,
  operationId: OP,
  expectedVersion: 2,
  enabled: false,
  maxBoost: 3,
  maxUnsolicitedPerSession: 1,
  factMaxAgeDays: 30,
  availabilityMaxAgeHours: 24,
  expiresAt: null,
  ownerLabel: 'Front desk',
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
})

describe('registration', () => {
  it('registers both proposal tools and the read tool', () => {
    const registry = createOperatorRegistry()
    for (const tool of ['venues.propose_recommendation_policy', 'venues.propose_catalog_priority'])
      expect(registry.kinds.has(tool), tool).toBe(true)
    expect(registry.listTools().some((tool) => tool.name === 'venues.get_recommendations')).toBe(
      true,
    )
  })
})

describe('venues.recommendation-policy', () => {
  it('binds to the policy version, and "none" before a policy exists', async () => {
    expect(await venueRecommendationPolicyKind.targetVersion(policyArgs, ctx(fakeDb()))).toBe('2')
    expect(
      await venueRecommendationPolicyKind.targetVersion(
        { ...policyArgs, expectedVersion: null },
        ctx(fakeDb()),
      ),
    ).toBe('none')
    expect(await venueRecommendationPolicyKind.currentVersion(policyArgs, ctx(fakeDb()))).toBe(
      'none',
    )
  })

  it('writes through the canonical action with the approving person', async () => {
    mocks.upsertPolicy.mockResolvedValue({})
    const database = fakeDb({
      venueRecommendationPolicy: { findFirst: () => policyRow({ version: 3, enabled: false }) },
    })
    const outcome = await venueRecommendationPolicyKind.apply(policyArgs, apply(database))
    expect(outcome.result).toEqual({ venueId: VENUE, version: 3, enabled: false })
    expect(mocks.upsertPolicy.mock.calls[0]![0]).toMatchObject({
      tenantId: TENANT,
      venueId: VENUE,
      expectedVersion: 2,
      values: { enabled: false, ownerLabel: 'Front desk', expiresAt: null },
      actor: { id: 'user_owner' },
    })
  })

  it('turns a version conflict into a stale rejection', async () => {
    mocks.upsertPolicy.mockRejectedValueOnce(new RecommendationActionError('CONFLICT', 'moved'))
    await expect(
      venueRecommendationPolicyKind.apply(policyArgs, apply(fakeDb())),
    ).rejects.toBeInstanceOf(OperatorStaleError)
  })

  it('reverting a first policy turns it off instead of deleting it', async () => {
    mocks.upsertPolicy.mockResolvedValue({})
    const after = { ...policyArgs, version: 1, enabled: true }
    await venueRecommendationPolicyKind.revert!(
      {
        id: 'p0',
        kind: 'venues.recommendation-policy',
        args: policyArgs,
        beforeSnapshot: null,
        afterSnapshot: after,
        result: null,
        targetTenantId: TENANT,
        targetVenueId: VENUE,
        targetRef: null,
      },
      apply(fakeDb({ venueRecommendationPolicy: { findFirst: () => policyRow({ version: 2 }) } })),
    )
    expect(mocks.upsertPolicy.mock.calls[0]![0]).toMatchObject({
      expectedVersion: 1,
      values: { enabled: false, maxBoost: 3 },
    })
  })
})

describe('venues.catalog-priority', () => {
  const args = {
    tenantId: TENANT,
    venueId: VENUE,
    operationId: OP,
    itemId: 'item-1',
    priority: 'HIGH' as const,
  }
  const item = { venueCatalogItem: { findFirst: () => ({ id: 'item-1' }) } }

  it('hides an archived or foreign item at authorization', async () => {
    const database = fakeDb({
      venue: { findFirst: () => ({ id: VENUE }) },
      tenant: { findUnique: () => ({ id: TENANT }) },
    })
    await expect(venueCatalogPriorityKind.authorize!(args, ctx(database))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('records NORMAL as the before state of an item with no priority row', async () => {
    expect(await venueCatalogPriorityKind.snapshot(args, ctx(fakeDb(item)))).toEqual({
      itemId: 'item-1',
      priority: 'NORMAL',
    })
  })

  it('reverts to the previous priority, but not over a later change', async () => {
    mocks.setPriority.mockResolvedValue({ itemId: 'item-1', commercialPriority: 'NORMAL' })
    const original = {
      id: 'p0',
      kind: 'venues.catalog-priority',
      args,
      beforeSnapshot: { itemId: 'item-1', priority: 'NORMAL' },
      afterSnapshot: { itemId: 'item-1', priority: 'HIGH' },
      result: null,
      targetTenantId: TENANT,
      targetVenueId: VENUE,
      targetRef: null,
    }
    const unchanged = fakeDb({
      ...item,
      venueCatalogItemPriority: { findFirst: () => ({ priority: 'HIGH' }) },
    })
    await venueCatalogPriorityKind.revert!(original, apply(unchanged))
    expect(mocks.setPriority.mock.calls[0]![0]).toMatchObject({ priority: 'NORMAL' })

    const moved = fakeDb({
      ...item,
      venueCatalogItemPriority: { findFirst: () => ({ priority: 'LOW' }) },
    })
    await expect(venueCatalogPriorityKind.revert!(original, apply(moved))).rejects.toBeInstanceOf(
      OperatorStaleError,
    )
  })
})

describe('venues.catalog-item', () => {
  const fields = {
    category: 'cold_drink',
    name: 'Iced tea',
    availability: 'AVAILABLE',
    availabilityObservedAt: '2026-12-05T10:00:00.000Z',
  }
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'item-1',
    venueId: VENUE,
    stableKey: 'iced-tea',
    version: 1,
    category: 'cold_drink',
    name: 'Iced tea',
    description: null,
    placeId: null,
    routeNote: null,
    priceMinor: null,
    currency: null,
    sizeLabel: null,
    priceObservedAt: null,
    effectiveFrom: null,
    effectiveUntil: null,
    availability: 'AVAILABLE',
    availabilityObservedAt: new Date('2026-12-05T10:00:00.000Z'),
    hours: {},
    seasonalWindows: [],
    ingredients: { status: 'unknown', values: [] },
    allergens: { status: 'unknown', values: [] },
    dietary: {},
    sources: [],
    lastVerifiedAt: null,
    allowedClaims: [],
    archivedAt: null,
    updatedAt: NOW,
    ...overrides,
  })
  const createArgs = {
    tenantId: TENANT,
    venueId: VENUE,
    operationId: OP,
    action: 'save' as const,
    stableKey: 'iced-tea',
    fields,
  }

  it('creates an item with coerced dates and returns the stored state', async () => {
    mocks.saveItem.mockResolvedValue({ id: 'item-1' })
    const database = fakeDb({ venueCatalogItem: { findFirst: () => row() } })
    const parsed = venueCatalogItemKind.parse(createArgs)
    const outcome = await venueCatalogItemKind.apply(parsed, apply(database))
    expect(outcome.result).toEqual({
      venueId: VENUE,
      itemId: 'item-1',
      version: 1,
      archived: false,
    })
    const call = mocks.saveItem.mock.calls[0]![0]
    expect(call).toMatchObject({ stableKey: 'iced-tea', itemId: undefined })
    expect(call.data.availabilityObservedAt).toBeInstanceOf(Date)
    expect(call.data.hours).toEqual({})
    expect(await venueCatalogItemKind.targetVersion(parsed, ctx(database))).toBeNull()
  })

  it('refuses a save without a version for an existing item at parse time', () => {
    expect(() =>
      venueCatalogItemKind.parse({ ...createArgs, itemId: 'item-1', stableKey: undefined }),
    ).toThrow(/current version/u)
  })

  it('reports a route place of another venue as a classified refusal', async () => {
    const { RecommendationActionError } = await import('@pathfinder/db')
    mocks.saveItem.mockRejectedValueOnce(
      new RecommendationActionError('INVALID_INPUT', 'Route place not found'),
    )
    await expect(
      venueCatalogItemKind.apply(venueCatalogItemKind.parse(createArgs), apply(fakeDb())),
    ).rejects.toMatchObject({ code: 'CATALOG_ITEM_INVALID' })
  })

  it('reverts a new item by archiving it at the version it created', async () => {
    mocks.archiveItem.mockResolvedValue({})
    const after = { itemId: 'item-1', stableKey: 'iced-tea', version: 1, archived: false, fields }
    await venueCatalogItemKind.revert!(
      {
        id: 'p0',
        kind: 'venues.catalog-item',
        args: createArgs,
        beforeSnapshot: null,
        afterSnapshot: after,
        result: null,
        targetTenantId: TENANT,
        targetVenueId: VENUE,
        targetRef: null,
      },
      apply(
        fakeDb({ venueCatalogItem: { findFirst: () => row({ version: 2, archivedAt: NOW }) } }),
      ),
    )
    expect(mocks.archiveItem.mock.calls[0]![0]).toMatchObject({
      itemId: 'item-1',
      expectedVersion: 1,
      archived: true,
    })
  })

  it('reverts replaced facts by saving the recorded ones at the new version', async () => {
    mocks.saveItem.mockResolvedValue({ id: 'item-1' })
    const before = {
      itemId: 'item-1',
      stableKey: 'iced-tea',
      version: 1,
      archived: false,
      fields: { ...fields, name: 'Old name' },
    }
    await venueCatalogItemKind.revert!(
      {
        id: 'p0',
        kind: 'venues.catalog-item',
        args: createArgs,
        beforeSnapshot: before,
        afterSnapshot: { ...before, version: 2, fields },
        result: null,
        targetTenantId: TENANT,
        targetVenueId: VENUE,
        targetRef: null,
      },
      apply(fakeDb({ venueCatalogItem: { findFirst: () => row({ version: 3 }) } })),
    )
    expect(mocks.saveItem.mock.calls[0]![0]).toMatchObject({
      itemId: 'item-1',
      expectedVersion: 2,
      data: { name: 'Old name' },
    })
  })
})
