import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  bypass: vi.fn(async <T>(operation: () => Promise<T>) => operation()),
  update: vi.fn(),
}))

vi.mock('@pathfinder/db', () => ({
  VenueSecondLayerActionError: class VenueSecondLayerActionError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
    }
  },
  updateVenueSecondLayerAction: mocks.update,
  withTenantIsolationBypass: mocks.bypass,
  db: {},
}))

import { VenueSecondLayerActionError } from '@pathfinder/db'

import { router } from '../../core'
import type { TRPCContext } from '../../context'
import { adminSecondLayerRouter } from './second-layer'

const testRouter = router({ secondLayer: adminSecondLayerRouter })
const UPDATED = new Date('2026-12-05T11:00:00.000Z')

function context(isPlatformAdmin = true): TRPCContext {
  return {
    db: {} as TRPCContext['db'],
    headers: new Headers(),
    session: {
      userId: 'operator_1',
      activeTenantId: 'tenant_other',
      role: 'STAFF',
      isPlatformAdmin,
    },
  }
}

const input = {
  tenantId: 'tenant-a',
  venueId: 'venue-a',
  enabled: true,
  expectedUpdatedAt: UPDATED,
}

describe('admin second layer entitlement', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects a non-admin before the bypass', async () => {
    await expect(
      testRouter.createCaller(context(false)).secondLayer.setSecondLayerEntitlement(input),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(mocks.bypass).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('goes through the shared action with the session admin and never returns the link', async () => {
    mocks.update.mockResolvedValue({
      enabled: true,
      label: 'Employee',
      employeeLinkIssued: true,
      linkRotated: true,
      changed: true,
      updatedAt: new Date('2026-12-05T11:00:01.000Z'),
    })
    const result = await testRouter
      .createCaller(context())
      .secondLayer.setSecondLayerEntitlement(input)
    expect(mocks.update).toHaveBeenCalledWith({
      tenantId: 'tenant-a',
      venueId: 'venue-a',
      expectedUpdatedAt: UPDATED,
      enabled: true,
      actor: { id: 'operator_1', role: 'PLATFORM_ADMIN' },
    })
    expect(result).toEqual({
      id: 'venue-a',
      secondLayerEnabled: true,
      secondLayerLabel: 'Employee',
      updatedAt: new Date('2026-12-05T11:00:01.000Z'),
      replayed: false,
    })
  })

  it('maps a moved or missing venue to CONFLICT and NOT_FOUND', async () => {
    const caller = testRouter.createCaller(context()).secondLayer
    mocks.update.mockRejectedValueOnce(new VenueSecondLayerActionError('STALE', 'moved'))
    await expect(caller.setSecondLayerEntitlement(input)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    mocks.update.mockRejectedValueOnce(new VenueSecondLayerActionError('NOT_FOUND', 'gone'))
    await expect(caller.setSecondLayerEntitlement(input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })
})
