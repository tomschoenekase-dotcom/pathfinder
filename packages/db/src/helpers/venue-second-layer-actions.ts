import { randomUUID } from 'node:crypto'

import { db } from '../client'
import { writeAuditLogStrict } from './audit'

/**
 * The employee assistant ("second layer"): a paid per-venue entitlement that staff open with a
 * secret link. Turning it on issues a fresh link, turning it off revokes the link, and a rotation
 * replaces it. The link is never written to the audit log or returned by this action.
 */
export type VenueSecondLayerActor = Readonly<{ id: string; role: string }>
export type VenueSecondLayerActionClient = Pick<typeof db, '$transaction'>

export class VenueSecondLayerActionError extends Error {
  constructor(
    /** STALE: the venue changed since the caller read it. */
    readonly code: 'NOT_FOUND' | 'STALE' | 'INVALID_INPUT',
    message: string,
  ) {
    super(message)
    this.name = 'VenueSecondLayerActionError'
  }
}

export type VenueSecondLayerState = Readonly<{
  enabled: boolean
  label: string
  employeeLinkIssued: boolean
  updatedAt: Date
}>

const SECOND_LAYER_SELECT = {
  id: true,
  secondLayerEnabled: true,
  secondLayerLabel: true,
  secondLayerAccessKey: true,
  updatedAt: true,
} as const

export async function updateVenueSecondLayerAction(
  input: Readonly<{
    tenantId: string
    venueId: string
    expectedUpdatedAt: Date
    enabled?: boolean
    label?: string
    rotateLink?: boolean
    actor: VenueSecondLayerActor
  }>,
  client: VenueSecondLayerActionClient = db,
): Promise<VenueSecondLayerState & { linkRotated: boolean; changed: boolean }> {
  const { tenantId, venueId } = input
  return client.$transaction(async (tx) => {
    const venue = await tx.venue.findFirst({
      where: { id: venueId, tenantId },
      select: SECOND_LAYER_SELECT,
    })
    if (!venue) throw new VenueSecondLayerActionError('NOT_FOUND', 'Venue not found.')
    if (venue.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      throw new VenueSecondLayerActionError('STALE', 'The venue changed since it was read.')
    }

    const enabled = input.enabled ?? venue.secondLayerEnabled
    if (!enabled && input.rotateLink) {
      throw new VenueSecondLayerActionError(
        'INVALID_INPUT',
        'Turn the employee assistant on before issuing a new link.',
      )
    }
    const label = input.label ?? venue.secondLayerLabel
    if (
      enabled === venue.secondLayerEnabled &&
      label === venue.secondLayerLabel &&
      !input.rotateLink &&
      (!enabled || venue.secondLayerAccessKey)
    ) {
      // Nothing would change: keep the version and the link, write no audit entry.
      return {
        enabled,
        label,
        employeeLinkIssued: venue.secondLayerAccessKey !== null && enabled,
        updatedAt: venue.updatedAt,
        linkRotated: false,
        changed: false,
      }
    }
    const turningOn = enabled && !venue.secondLayerEnabled
    const linkRotated =
      enabled && (turningOn || input.rotateLink === true || !venue.secondLayerAccessKey)
    const accessKey = !enabled ? null : linkRotated ? randomUUID() : venue.secondLayerAccessKey
    const updatedAt = new Date(Math.max(Date.now(), venue.updatedAt.getTime() + 1))

    const changed = await tx.venue.updateMany({
      where: { id: venueId, tenantId, updatedAt: venue.updatedAt },
      data: {
        secondLayerEnabled: enabled,
        secondLayerLabel: label,
        secondLayerAccessKey: accessKey,
        updatedAt,
      },
    })
    if (changed.count !== 1) {
      throw new VenueSecondLayerActionError('STALE', 'The venue changed since it was read.')
    }
    await writeAuditLogStrict(
      {
        tenantId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        action: 'venue.second-layer.configured',
        targetType: 'Venue',
        targetId: venueId,
        beforeState: { enabled: venue.secondLayerEnabled, label: venue.secondLayerLabel },
        afterState: { enabled, label, linkRotated },
      },
      tx,
    )
    return {
      enabled,
      label,
      employeeLinkIssued: accessKey !== null,
      updatedAt,
      linkRotated,
      changed: true,
    }
  })
}
