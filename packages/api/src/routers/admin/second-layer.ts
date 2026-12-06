import { TRPCError } from '@trpc/server'
import { z } from 'zod'

import {
  db,
  updateVenueSecondLayerAction,
  VenueSecondLayerActionError,
  withTenantIsolationBypass,
} from '@pathfinder/db'

import { router } from '../../core'
import { adminProcedure } from '../../trpc'

const targetInput = z
  .object({
    tenantId: z.string().min(1).max(128),
    venueId: z.string().min(1).max(128),
  })
  .strict()

export const adminSecondLayerRouter = router({
  getSecondLayerEntitlement: adminProcedure.input(targetInput).query(({ input }) =>
    withTenantIsolationBypass(async () => {
      const venue = await db.venue.findFirst({
        where: { id: input.venueId, tenantId: input.tenantId },
        select: {
          id: true,
          secondLayerEnabled: true,
          secondLayerLabel: true,
          updatedAt: true,
        },
      })
      if (!venue) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue not found' })
      return venue
    }),
  ),

  setSecondLayerEntitlement: adminProcedure
    .input(
      targetInput
        .extend({
          enabled: z.boolean(),
          expectedUpdatedAt: z.coerce.date(),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) =>
      withTenantIsolationBypass(async () => {
        try {
          const result = await updateVenueSecondLayerAction({
            tenantId: input.tenantId,
            venueId: input.venueId,
            expectedUpdatedAt: input.expectedUpdatedAt,
            enabled: input.enabled,
            actor: { id: ctx.session.userId, role: 'PLATFORM_ADMIN' },
          })
          return {
            id: input.venueId,
            secondLayerEnabled: result.enabled,
            secondLayerLabel: result.label,
            updatedAt: result.updatedAt,
            replayed: !result.changed,
          }
        } catch (error) {
          if (error instanceof VenueSecondLayerActionError) {
            throw new TRPCError({
              code: error.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'CONFLICT',
              message:
                error.code === 'NOT_FOUND'
                  ? 'Venue not found'
                  : 'Second-layer entitlement changed; refresh and try again.',
            })
          }
          throw error
        }
      }),
    ),
})
