/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ upsertPolicy: vi.fn(), setPriority: vi.fn() }))

vi.mock('@pathfinder/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pathfinder/db')>()),
  upsertVenueRecommendationPolicyAction: mocks.upsertPolicy,
  setVenueCatalogItemPriorityAction: mocks.setPriority,
}))

import { OperatorCapability } from '@pathfinder/contracts/operator-mcp'
import { RecommendationActionError } from '@pathfinder/db'

import { OperatorStaleError } from '../proposals'
import { createOperatorRegistry } from '../registry'
import { venueCatalogPriorityKind, venueRecommendationPolicyKind } from './venue-recommendations'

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
  mocks.upsertPolicy.mockReset()
  mocks.setPriority.mockReset()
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
