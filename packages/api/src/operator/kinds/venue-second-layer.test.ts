/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma delegate surface */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ update: vi.fn() }))

vi.mock('@pathfinder/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pathfinder/db')>()),
  updateVenueSecondLayerAction: mocks.update,
}))

import { OperatorCapability, OPERATOR_ALWAYS_ASK_TOOLS } from '@pathfinder/contracts/operator-mcp'
import { VenueSecondLayerActionError } from '@pathfinder/db'

import { OperatorStaleError } from '../proposals'
import { createOperatorRegistry } from '../registry'
import { venueSecondLayerKind } from './venue-second-layer'

const TENANT = 'tenant-a'
const VENUE = 'venue-a'
const OP = '8a1f1c0e-2f87-4b5e-9d57-6a2b6d7a9d10'
const NOW = new Date('2026-12-05T12:00:00.000Z')
const UPDATED = '2026-12-05T11:00:00.000Z'
const SECRET = '6f1d3a3e-7c41-4c38-9f0e-2b8c5e4d1a90'

const grant = {
  grantId: 'grant-1',
  allTenants: false,
  tenantIds: [TENANT],
  capabilities: [...OperatorCapability.options],
} as any

function venueDb(venue: Record<string, unknown> | null) {
  return {
    tenant: { findUnique: async () => ({ id: TENANT }) },
    venue: { findFirst: async () => venue },
  } as any
}

const enabledVenue = {
  id: VENUE,
  secondLayerEnabled: true,
  secondLayerLabel: 'Staff',
  secondLayerAccessKey: SECRET,
  updatedAt: new Date(UPDATED),
}
const ctx = (database: any) => ({ database, grant, now: NOW }) as any
const apply = (database: any) =>
  ({
    ...ctx(database),
    actor: { type: 'HUMAN', id: 'user_owner', role: 'PLATFORM_ADMIN' },
    proposalId: 'p1',
    operationId: OP,
  }) as any
const base = { tenantId: TENANT, venueId: VENUE, operationId: OP, expectedUpdatedAt: UPDATED }
const stored = (args: unknown, before: unknown, after: unknown) =>
  ({
    id: 'p0',
    kind: 'venues.second-layer',
    args,
    beforeSnapshot: before,
    afterSnapshot: after,
    result: null,
    targetTenantId: TENANT,
    targetVenueId: VENUE,
    targetRef: null,
  }) as any

beforeEach(() => vi.clearAllMocks())

describe('venues.second-layer', () => {
  it('is registered, always asks a person, and has a read tool', () => {
    const registry = createOperatorRegistry()
    expect(registry.kinds.has('venues.propose_second_layer')).toBe(true)
    expect(OPERATOR_ALWAYS_ASK_TOOLS).toContain('venues.propose_second_layer')
    expect(registry.listTools().some((tool) => tool.name === 'venues.get_second_layer')).toBe(true)
  })

  it('needs a change and refuses a link while turning off', () => {
    expect(() => venueSecondLayerKind.parse(base)).toThrow()
    expect(() =>
      venueSecondLayerKind.parse({ ...base, enabled: false, rotateLink: true }),
    ).toThrow()
    expect(venueSecondLayerKind.parse({ ...base, label: '  Crew ' }).label).toBe('Crew')
  })

  it('reads the state without the link and binds to the venue version', async () => {
    const registry = createOperatorRegistry()
    const read = await registry.callTool(
      'venues.get_second_layer',
      { tenantId: TENANT, venueId: VENUE },
      { grant, now: NOW, requestId: 'r1', database: venueDb(enabledVenue) } as any,
    )
    expect(read).toEqual({
      tenantId: TENANT,
      venueId: VENUE,
      enabled: true,
      label: 'Staff',
      employeeLinkIssued: true,
      updatedAt: UPDATED,
    })
    expect(JSON.stringify(read)).not.toContain(SECRET)
    const args = venueSecondLayerKind.parse({ ...base, enabled: false })
    expect(await venueSecondLayerKind.currentVersion(args, ctx(venueDb(enabledVenue)))).toBe(
      UPDATED,
    )
    const snapshot = await venueSecondLayerKind.snapshot(args, ctx(venueDb(enabledVenue)))
    expect(JSON.stringify(snapshot)).not.toContain(SECRET)
  })

  it('applies through the shared action and never returns the link', async () => {
    mocks.update.mockResolvedValue({
      enabled: true,
      label: 'Crew',
      employeeLinkIssued: true,
      linkRotated: true,
      updatedAt: new Date('2026-12-05T12:00:01.000Z'),
    })
    const outcome = await venueSecondLayerKind.apply(
      venueSecondLayerKind.parse({ ...base, enabled: true, label: 'Crew' }),
      apply(venueDb(enabledVenue)),
    )
    expect(mocks.update.mock.calls[0]![0]).toMatchObject({
      tenantId: TENANT,
      venueId: VENUE,
      enabled: true,
      label: 'Crew',
      expectedUpdatedAt: new Date(UPDATED),
      actor: { id: 'user_owner' },
    })
    expect(outcome.result).toMatchObject({ enabled: true, label: 'Crew', linkRotated: true })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
  })

  it('classifies a moved venue as stale and an impossible change as a refusal', async () => {
    const args = venueSecondLayerKind.parse({ ...base, rotateLink: true })
    mocks.update.mockRejectedValueOnce(new VenueSecondLayerActionError('STALE', 'moved'))
    await expect(
      venueSecondLayerKind.apply(args, apply(venueDb(enabledVenue))),
    ).rejects.toBeInstanceOf(OperatorStaleError)
    mocks.update.mockRejectedValueOnce(new VenueSecondLayerActionError('INVALID_INPUT', 'off'))
    await expect(
      venueSecondLayerKind.apply(args, apply(venueDb(enabledVenue))),
    ).rejects.toMatchObject({ code: 'SECOND_LAYER_INVALID' })
  })

  it('reverts on/off and the label at the version it wrote, but not a link rotation', async () => {
    mocks.update.mockResolvedValue({
      enabled: false,
      label: 'Employee',
      employeeLinkIssued: false,
      linkRotated: false,
      updatedAt: new Date('2026-12-05T13:00:00.000Z'),
    })
    const before = {
      enabled: false,
      label: 'Employee',
      employeeLinkIssued: false,
      updatedAt: '2026-12-05T10:00:00.000Z',
    }
    const after = { enabled: true, label: 'Crew', employeeLinkIssued: true, updatedAt: UPDATED }
    await venueSecondLayerKind.revert!(
      stored({ ...base, enabled: true, label: 'Crew' }, before, after),
      apply(venueDb(enabledVenue)),
    )
    expect(mocks.update.mock.calls[0]![0]).toMatchObject({
      enabled: false,
      label: 'Employee',
      expectedUpdatedAt: new Date(UPDATED),
    })
    await expect(
      venueSecondLayerKind.revert!(
        stored({ ...base, rotateLink: true }, after, after),
        apply(venueDb(enabledVenue)),
      ),
    ).rejects.toMatchObject({ code: 'SECOND_LAYER_INVALID' })
  })
})
