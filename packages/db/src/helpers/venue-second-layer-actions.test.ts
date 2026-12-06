/* eslint-disable @typescript-eslint/no-explicit-any -- loose fakes for the Prisma transaction surface */
import { describe, expect, it, vi } from 'vitest'

import {
  updateVenueSecondLayerAction,
  VenueSecondLayerActionError,
} from './venue-second-layer-actions'

const UPDATED = new Date('2026-12-05T11:00:00.000Z')
const actor = { id: 'user_owner', role: 'PLATFORM_ADMIN' }
const KEY = '6f1d3a3e-7c41-4c38-9f0e-2b8c5e4d1a90'

function client(venue: Record<string, unknown> | null, count = 1) {
  const updateMany = vi.fn<(args: any) => Promise<{ count: number }>>(async () => ({ count }))
  const auditCreate = vi.fn<(args: any) => Promise<object>>(async () => ({}))
  const tx = {
    venue: { findFirst: vi.fn(async () => venue), updateMany },
    auditLog: { create: auditCreate },
  }
  return {
    updateMany,
    auditCreate,
    db: { $transaction: (run: (inner: typeof tx) => unknown) => run(tx) } as any,
  }
}

const off = {
  id: 'venue-a',
  secondLayerEnabled: false,
  secondLayerLabel: 'Employee',
  secondLayerAccessKey: null,
  updatedAt: UPDATED,
}
const on = { ...off, secondLayerEnabled: true, secondLayerAccessKey: KEY }
const base = { tenantId: 'tenant-a', venueId: 'venue-a', expectedUpdatedAt: UPDATED, actor }

describe('updateVenueSecondLayerAction', () => {
  it('turns it on with a fresh link scoped to the tenant and audits without the link', async () => {
    const fake = client(off)
    const result = await updateVenueSecondLayerAction(
      { ...base, enabled: true, label: 'Crew' },
      fake.db,
    )
    const update = fake.updateMany.mock.calls[0]![0]
    expect(update.where).toEqual({ id: 'venue-a', tenantId: 'tenant-a', updatedAt: UPDATED })
    expect(update.data).toMatchObject({ secondLayerEnabled: true, secondLayerLabel: 'Crew' })
    expect(update.data.secondLayerAccessKey).toMatch(/^[0-9a-f-]{36}$/u)
    expect(result).toMatchObject({
      enabled: true,
      label: 'Crew',
      employeeLinkIssued: true,
      linkRotated: true,
    })
    const audit = JSON.stringify(fake.auditCreate.mock.calls[0]![0])
    expect(audit).toContain('venue.second-layer.configured')
    expect(audit).not.toContain(update.data.secondLayerAccessKey)
    expect(JSON.stringify(result)).not.toContain(update.data.secondLayerAccessKey)
  })

  it('keeps the link on a rename and replaces it on rotation', async () => {
    const rename = client(on)
    await updateVenueSecondLayerAction({ ...base, label: 'Staff' }, rename.db)
    expect(rename.updateMany.mock.calls[0]![0].data.secondLayerAccessKey).toBe(KEY)
    const rotate = client(on)
    const rotated = await updateVenueSecondLayerAction({ ...base, rotateLink: true }, rotate.db)
    expect(rotate.updateMany.mock.calls[0]![0].data.secondLayerAccessKey).not.toBe(KEY)
    expect(rotated.linkRotated).toBe(true)
  })

  it('revokes the link when turned off and still stores a label', async () => {
    const fake = client(on)
    const result = await updateVenueSecondLayerAction(
      { ...base, enabled: false, label: 'Employee' },
      fake.db,
    )
    expect(fake.updateMany.mock.calls[0]![0].data).toMatchObject({
      secondLayerEnabled: false,
      secondLayerAccessKey: null,
      secondLayerLabel: 'Employee',
    })
    expect(result).toMatchObject({ enabled: false, employeeLinkIssued: false, linkRotated: false })
  })

  it('changes nothing, keeps the version and writes no audit when the state already matches', async () => {
    const fake = client(on)
    const result = await updateVenueSecondLayerAction({ ...base, enabled: true }, fake.db)
    expect(result).toMatchObject({ changed: false, linkRotated: false, updatedAt: UPDATED })
    expect(fake.updateMany).not.toHaveBeenCalled()
    expect(fake.auditCreate).not.toHaveBeenCalled()
  })

  it('refuses a missing venue, a moved venue and a link while off', async () => {
    await expect(
      updateVenueSecondLayerAction({ ...base, enabled: true }, client(null).db),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      updateVenueSecondLayerAction(
        { ...base, enabled: true, expectedUpdatedAt: new Date('2026-12-05T10:00:00.000Z') },
        client(off).db,
      ),
    ).rejects.toMatchObject({ code: 'STALE' })
    await expect(
      updateVenueSecondLayerAction({ ...base, enabled: true }, client(off, 0).db),
    ).rejects.toMatchObject({ code: 'STALE' })
    await expect(
      updateVenueSecondLayerAction({ ...base, rotateLink: true }, client(off).db),
    ).rejects.toBeInstanceOf(VenueSecondLayerActionError)
  })
})
