/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { describe, expect, it, vi } from 'vitest'

import { OperatorCapability } from '@pathfinder/contracts/operator-mcp'

import { createOperatorRegistry } from './registry'

const grant = {
  grantId: 'grant-1',
  allTenants: false,
  tenantIds: ['tenant-a'],
  capabilities: [...OperatorCapability.options],
} as any

function call(args: Record<string, unknown>) {
  const findMany = vi.fn<(query: any) => Promise<unknown[]>>(async () => [])
  const result = createOperatorRegistry().callTool('operator.list_proposals', args, {
    grant,
    now: new Date('2026-12-05T12:00:00.000Z'),
    requestId: 'request-1',
    database: { operatorProposal: { findMany, findFirst: async () => null } },
  } as any)
  return { findMany, result }
}

describe('operator.list_proposals', () => {
  it('lists a venue change history inside the connection grant', async () => {
    const { findMany, result } = call({
      tenantId: 'tenant-a',
      venueId: 'venue-a',
      kind: 'guide.settings',
      status: 'APPLIED',
    })
    await expect(result).resolves.toMatchObject({ items: [] })
    expect(findMany.mock.calls[0]![0].where).toEqual({
      grantId: 'grant-1',
      planId: null,
      status: 'APPLIED',
      targetTenantId: 'tenant-a',
      targetVenueId: 'venue-a',
      kind: 'guide.settings',
    })
  })

  it('keeps the unfiltered list to the connection grant', async () => {
    const { findMany, result } = call({})
    await result
    expect(findMany.mock.calls[0]![0].where).toEqual({ grantId: 'grant-1', planId: null })
  })
})
