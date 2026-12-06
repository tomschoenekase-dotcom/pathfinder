/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { describe, expect, it, vi } from 'vitest'

import { OperatorCapability } from '@pathfinder/contracts/operator-mcp'

import { createOperatorRegistry } from '../registry'
import { changedFieldNames } from './venue-audit-trail'

const TENANT = 'tenant-a'
const VENUE = 'venue-a'
const NOW = new Date('2026-12-05T12:00:00.000Z')
const FLOOR = '0b6d1c3a-1f2e-4c5d-8e9f-0a1b2c3d4e5f'

const grant = {
  grantId: 'grant-1',
  allTenants: false,
  tenantIds: [TENANT],
  capabilities: [...OperatorCapability.options],
} as any

type Row = {
  id: string
  createdAt: Date
  action: string
  targetType: string
  targetId: string
  actorType: string
  actorId: string
  actorRole: string
  beforeState: unknown
  afterState: unknown
}

function row(index: number, overrides: Partial<Row>): Row {
  return {
    id: `audit-${String(index).padStart(4, '0')}`,
    createdAt: new Date(NOW.getTime() - index * 1000),
    action: 'venue.updated',
    targetType: 'Venue',
    targetId: VENUE,
    actorType: 'HUMAN',
    actorId: 'user_owner',
    actorRole: 'OWNER',
    beforeState: null,
    afterState: null,
    ...overrides,
  }
}

/** A fake that honours the keyset filter, order and take of the real query. */
function fakeDb(rows: Row[], owners: Record<string, Array<{ id: string; venueId: string }>>) {
  const sorted = [...rows].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1),
  )
  const auditFindMany = vi.fn(async (args: any) => {
    expect(args.where.tenantId).toBe(TENANT)
    expect(args.select.ipAddress).toBeUndefined()
    expect(args.select.userAgent).toBeUndefined()
    const or = args.where.OR as any[] | undefined
    const after = or ? { at: or[0].createdAt.lt as Date, id: or[1].id.lt as string } : null
    return sorted
      .filter((r) => args.where.targetType.in.includes(r.targetType))
      .filter(
        (r) =>
          !after ||
          r.createdAt < after.at ||
          (r.createdAt.getTime() === after.at.getTime() && r.id < after.id),
      )
      .slice(0, args.take)
  })
  const delegate = (type: string) => ({
    findMany: vi.fn(async (args: any) => {
      expect(args.where.tenantId).toBe(TENANT)
      return (owners[type] ?? []).filter((owner) => args.where.id.in.includes(owner.id))
    }),
  })
  const database: any = {
    tenant: { findUnique: async () => ({ id: TENANT }) },
    venue: { findFirst: async () => ({ id: VENUE }) },
    auditLog: {
      findMany: auditFindMany,
      findFirst: async (args: any) =>
        sorted.find(
          (r) => r.id === args.where.id && r.createdAt.getTime() === args.where.createdAt.getTime(),
        ) ?? null,
    },
    place: delegate('Place'),
    venueFloor: delegate('VenueFloor'),
    operationalUpdate: delegate('OperationalUpdate'),
    personalityProfile: delegate('PersonalityProfile'),
  }
  return { database, auditFindMany }
}

async function list(database: any, extra: Record<string, unknown> = {}) {
  return (await createOperatorRegistry().callTool(
    'venues.list_audit_trail',
    { tenantId: TENANT, venueId: VENUE, ...extra },
    { grant, now: NOW, requestId: 'r1', database } as any,
  )) as any
}

describe('venues.list_audit_trail', () => {
  it('keeps this venue and what it owns, matches deleted records by their recorded venue', async () => {
    const { database } = fakeDb(
      [
        row(1, { beforeState: { name: 'Old' }, afterState: { name: 'New', email: 'a@b.c' } }),
        row(2, { targetId: 'venue-b' }),
        row(3, { action: 'place.updated', targetType: 'Place', targetId: 'place-1' }),
        row(4, { action: 'place.updated', targetType: 'Place', targetId: 'place-other' }),
        row(5, {
          action: 'place.deleted',
          targetType: 'Place',
          targetId: 'place-gone',
          beforeState: { venueId: VENUE, name: 'Removed Pavilion' },
        }),
        row(6, { action: 'floor.updated', targetType: 'VenueFloor', targetId: 'not-a-uuid' }),
        row(7, { action: 'floor.updated', targetType: 'VenueFloor', targetId: FLOOR }),
      ],
      {
        Place: [
          { id: 'place-1', venueId: VENUE },
          { id: 'place-other', venueId: 'venue-b' },
        ],
        VenueFloor: [{ id: FLOOR, venueId: VENUE }],
      },
    )
    const page = await list(database)
    expect(page.items.map((item: any) => item.id)).toEqual([
      'audit-0001',
      'audit-0003',
      'audit-0005',
      'audit-0007',
    ])
    expect(page.items[0]).toMatchObject({
      action: 'venue.updated',
      actor: { type: 'HUMAN', id: 'user_owner', role: 'OWNER' },
      changedFields: ['name', 'email'],
      targetGone: false,
    })
    expect(page.items[2].targetGone).toBe(true)
    expect(JSON.stringify(page)).not.toContain('a@b.c')
    expect(JSON.stringify(page)).not.toContain('Removed Pavilion')
    expect(page.complete).toBe(true)
    // The malformed id never reaches the uuid column.
    const floorIds = database.venueFloor.findMany.mock.calls.flatMap((c: any) => c[0].where.id.in)
    expect(floorIds).toEqual([FLOOR])
  })

  it('pages through a busy tenant without skipping or repeating rows', async () => {
    const rows = Array.from({ length: 260 }, (_, index) =>
      row(index + 1, index % 4 === 0 ? {} : { targetId: 'venue-b' }),
    )
    const { database } = fakeDb(rows, {})
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await list(database, { limit: 10, ...(cursor ? { cursor } : {}) })
      seen.push(...page.items.map((item: any) => item.id))
      expect(page.complete).toBe(page.nextCursor === null)
      cursor = page.nextCursor ?? undefined
      pages += 1
    } while (cursor && pages < 20)
    expect(seen).toEqual(rows.filter((_, index) => index % 4 === 0).map((r) => r.id))
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('stops after a bounded scan and hands back a cursor when nothing matched yet', async () => {
    const rows = Array.from({ length: 700 }, (_, index) => row(index + 1, { targetId: 'venue-b' }))
    const { database, auditFindMany } = fakeDb(rows, {})
    const page = await list(database)
    expect(page.items).toEqual([])
    expect(page.complete).toBe(false)
    expect(auditFindMany).toHaveBeenCalledTimes(5)
    const next = await list(database, { cursor: page.nextCursor })
    expect(next.complete).toBe(true)
  })

  it('refuses a cursor issued for another venue', async () => {
    const { database } = fakeDb(
      Array.from({ length: 30 }, (_, index) => row(index + 1, {})),
      {},
    )
    const page = await list(database, { limit: 5 })
    await expect(
      createOperatorRegistry().callTool(
        'venues.list_audit_trail',
        { tenantId: TENANT, venueId: 'venue-b', cursor: page.nextCursor },
        { grant, now: NOW, requestId: 'r2', database } as any,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
  })
})
it('matches venue-keyed rows by the venue id and keeps client-level records out', async () => {
  const { database } = fakeDb(
    [
      row(1, { action: 'venue.distribution.updated', targetType: 'VenueDistribution' }),
      row(2, {
        action: 'venue.distribution.updated',
        targetType: 'VenueDistribution',
        targetId: 'venue-b',
      }),
      row(3, {
        action: 'personality.updated',
        targetType: 'PersonalityProfile',
        targetId: 'profile-client',
        afterState: { venueId: VENUE },
      }),
      row(4, {
        action: 'personality.updated',
        targetType: 'PersonalityProfile',
        targetId: 'profile-venue',
      }),
    ],
    {
      PersonalityProfile: [
        { id: 'profile-client', venueId: null as unknown as string },
        { id: 'profile-venue', venueId: VENUE },
      ],
    },
  )
  const page = await list(database)
  expect(page.items.map((item: any) => item.id)).toEqual(['audit-0001', 'audit-0004'])
  expect(page.items.every((item: any) => item.targetGone === false)).toBe(true)
})

describe('changedFieldNames', () => {
  it('names differing top-level keys only and drops odd key names', () => {
    expect(changedFieldNames({ a: 1, b: { x: 1 } }, { a: 1, b: { x: 2 }, c: 3 })).toEqual([
      'b',
      'c',
    ])
    expect(changedFieldNames(null, { 'bad key<script>': 1, ok: 2 })).toEqual(['ok'])
    expect(changedFieldNames([1], 'x')).toEqual([])
  })
})
