/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { describe, expect, it, vi } from 'vitest'

import { OperatorCapability } from '@pathfinder/contracts/operator-mcp'

import { createOperatorRegistry } from '../registry'
import { summarizeStage } from './guide-speed'

const TENANT = 'tenant-a'
const VENUE = 'venue-a'
const NOW = new Date('2026-12-05T12:00:00.000Z')

const grant = {
  grantId: 'grant-1',
  allTenants: false,
  tenantIds: [TENANT],
  capabilities: [...OperatorCapability.options],
} as any

function fakeDb(metadata: unknown[], total = metadata.length) {
  const count = vi.fn<(args: any) => Promise<number>>(async () => total)
  const findMany = vi.fn<(args: any) => Promise<Array<{ metadata: unknown; occurredAt: Date }>>>(
    async () =>
      metadata.map((value, index) => ({
        metadata: value,
        occurredAt: new Date(NOW.getTime() - (index + 1) * 60_000),
      })),
  )
  return {
    count,
    findMany,
    database: {
      tenant: { findUnique: async () => ({ id: TENANT }) },
      venue: { findFirst: async () => ({ id: VENUE }) },
      analyticsEvent: { count, findMany },
    } as any,
  }
}

function speed(database: any, extra: Record<string, unknown> = {}) {
  return createOperatorRegistry().callTool(
    'guide.get_speed',
    { tenantId: TENANT, venueId: VENUE, ...extra },
    { grant, now: NOW, requestId: 'r1', database } as any,
  ) as Promise<any>
}

describe('guide.get_speed', () => {
  it('summarizes each stage over the venue window and counts first turns and fallbacks', async () => {
    const fake = fakeDb([
      { firstTurn: true, totalMs: 1000, requestFirstTextMs: 400, modelMs: 700 },
      { totalMs: 3000, requestFirstTextMs: 900, modelMs: 2500, fallback: true },
      { totalMs: 2000, requestFirstTextMs: 'fast', modelMs: -5 },
      null,
    ])
    const result = await speed(fake.database)
    const where = fake.findMany.mock.calls[0]![0].where
    expect(where).toEqual({
      tenantId: TENANT,
      venueId: VENUE,
      eventType: 'message.received',
      occurredAt: { gte: new Date('2026-11-28T12:00:00.000Z'), lt: NOW },
    })
    expect(fake.count.mock.calls[0]![0].where).toEqual(where)
    expect(result).toMatchObject({
      answers: 4,
      measured: 4,
      firstTurns: 1,
      fallbacks: 1,
      from: '2026-11-28T12:00:00.000Z',
      to: NOW.toISOString(),
    })
    expect(result.stages.totalMs).toEqual({ samples: 3, p50: 2000, p90: 3000, max: 3000 })
    expect(result.stages.requestFirstTextMs).toEqual({ samples: 2, p50: 400, p90: 900, max: 900 })
    expect(result.stages.modelMs.samples).toBe(2)
    expect(result.stages.embeddingMs).toBeNull()
    expect(result.bySettings).toHaveLength(1)
    expect(result.bySettings[0]).toMatchObject({ settingsRevision: null, model: null, answers: 4 })
  })

  it('splits answers by the settings they ran with, most recently used first', async () => {
    const fast = {
      settingsRevision: 'rev-fast',
      model: 'model-a',
      requestedServiceTier: 'fast',
      requestedReasoningEffort: 'low',
    }
    const standard = { ...fast, settingsRevision: 'rev-std', requestedServiceTier: 'standard' }
    const fake = fakeDb([
      { ...fast, requestFirstTextMs: 300, totalMs: 900 },
      { ...fast, requestFirstTextMs: 500, totalMs: 1100 },
      { ...standard, requestFirstTextMs: 1500, totalMs: 4000 },
    ])
    const result = await speed(fake.database)
    expect(result.bySettings.map((group: any) => group.settingsRevision)).toEqual([
      'rev-fast',
      'rev-std',
    ])
    expect(result.bySettings[0]).toMatchObject({
      model: 'model-a',
      requestedServiceTier: 'fast',
      requestedReasoningEffort: 'low',
      answers: 2,
      firstAt: '2026-12-05T11:58:00.000Z',
      lastAt: '2026-12-05T11:59:00.000Z',
      requestFirstTextMs: { samples: 2, p50: 300, p90: 500, max: 500 },
    })
    expect(result.bySettings[1].totalMs).toEqual({ samples: 1, p50: 4000, p90: 4000, max: 4000 })
  })

  it('reads an explicit window and refuses a reversed or oversized one', async () => {
    const fake = fakeDb([], 0)
    const result = await speed(fake.database, {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-15T00:00:00.000Z',
    })
    expect(result).toMatchObject({ answers: 0, measured: 0 })
    expect(result.stages.totalMs).toBeNull()
    await expect(
      speed(fake.database, { from: '2026-11-15T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' }),
    ).rejects.toThrow()
    await expect(speed(fake.database, { from: '2026-10-01T00:00:00.000Z' })).rejects.toThrow()
  })
})

describe('summarizeStage', () => {
  it('uses nearest-rank percentiles', () => {
    const values = Array.from({ length: 10 }, (_, index) => (index + 1) * 100)
    expect(summarizeStage(values)).toEqual({ samples: 10, p50: 500, p90: 900, max: 1000 })
    expect(summarizeStage([7])).toEqual({ samples: 1, p50: 7, p90: 7, max: 7 })
    expect(summarizeStage([])).toBeNull()
  })
})
