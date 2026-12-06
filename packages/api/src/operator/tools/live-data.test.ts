/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/guest-knowledge-policy', () => ({
  resolveGuestKnowledgePolicy: vi.fn(async () => ({ liveConnectors: { activeCount: 1 } })),
}))

import { OperatorCapability, OPERATOR_MCP_OUTPUTS } from '@pathfinder/contracts/operator-mcp'

import { liveDataReadTools } from './live-data'

const TENANT = 'tenant-a'
const VENUE = 'venue-a'
const NOW = new Date('2026-12-05T12:00:00.000Z')

const connectorRow = {
  id: 'feed-1',
  venueId: VENUE,
  name: 'Home game',
  kind: 'SPORTS_SCORE',
  provider: 'example_sports',
  resourceId: 'game-1',
  resourceLabel: 'Tonight',
  endpointUrl: 'https://feeds.example-sports.com/v1/game',
  endpointHost: 'feeds.example-sports.com',
  mapping: { fields: { homeScore: { pointer: '/home', type: 'integer' } } },
  pollIntervalSeconds: 60,
  freshnessBudgetSeconds: 180,
  timezone: 'America/Chicago',
  state: 'DISABLED',
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorCategory: null,
  lastErrorAt: null,
  consecutiveFailures: 0,
  lastTestAt: new Date('2026-12-05T11:59:00.000Z'),
  lastTestOutcome: 'SUCCESS',
  lastTestErrorCategory: null,
  lastTestPreview: { homeScore: 3 },
  updatedAt: new Date('2026-12-05T11:00:00.000Z'),
  observation: null,
}

function context(findMany: (args: any) => unknown) {
  return {
    grant: {
      grantId: 'grant-1',
      allTenants: false,
      tenantIds: [TENANT],
      capabilities: [...OperatorCapability.options],
    },
    now: NOW,
    database: {
      tenant: { findUnique: async () => ({ id: TENANT }) },
      venue: { findFirst: async () => ({ id: VENUE }) },
      liveDataConnector: { findMany },
    },
  } as any
}

describe('venues.get_live_data', () => {
  const tool = liveDataReadTools.find((entry) => entry.name === 'venues.get_live_data')!

  it('returns each feed with its test preview, matching the strict contract output', async () => {
    const findMany = vi.fn<(args: any) => Promise<unknown[]>>(async () => [connectorRow])
    const result = await tool.handler({ tenantId: TENANT, venueId: VENUE }, context(findMany))
    expect(OPERATOR_MCP_OUTPUTS['venues.get_live_data'].parse(result)).toBeTruthy()
    expect(result).toMatchObject({
      connectors: [
        {
          connectorId: 'feed-1',
          kind: 'sports_score',
          enabled: false,
          lastTest: { outcome: 'SUCCESS', preview: { homeScore: 3 } },
          updatedAt: '2026-12-05T11:00:00.000Z',
        },
      ],
    })
  })

  it('reads only the granted venue and never lists reviewed source connections', async () => {
    const findMany = vi.fn<(args: any) => Promise<unknown[]>>(async () => [])
    await tool.handler({ tenantId: TENANT, venueId: VENUE }, context(findMany))
    expect(findMany.mock.calls[0]![0].where).toEqual({
      tenantId: TENANT,
      venueId: VENUE,
      provider: { not: 'source_connection_v1' },
    })
  })
})
