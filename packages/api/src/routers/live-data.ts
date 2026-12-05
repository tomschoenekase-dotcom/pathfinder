import { TRPCError } from '@trpc/server'

import { LIVE_DATA_LIMITS } from '@pathfinder/contracts/live-data'
import {
  createLiveDataConnectorAction,
  LiveDataConnectorActionError,
  setLiveDataConnectorEnabledAction,
  updateLiveDataConnectorAction,
  writeAuditLogStrict,
} from '@pathfinder/db'
import { enqueueLiveDataPoll } from '@pathfinder/jobs'

import { router } from '../core'
import { resolveGuestKnowledgePolicy } from '../lib/guest-knowledge-policy'
import {
  checkedLiveDataEndpoint,
  LiveDataEndpointError,
  liveDataConnectorDto,
  liveDataConnectorSelect,
  type LiveDataConnectorRow,
} from '../lib/live-data-connectors'
import { requireRole } from '../middleware/require-role'
import {
  CreateLiveDataConnectorInput,
  ListLiveDataConnectorsInput,
  LiveDataConnectorIdInput,
  LiveDataPolicyInput,
  UpdateLiveDataConnectorInput,
} from '../schemas/live-data'
import { tenantProcedure } from '../trpc'

export { CreateLiveDataConnectorInput, UpdateLiveDataConnectorInput } from '../schemas/live-data'

const ACTION_ERROR_CODE = {
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  STALE: 'CONFLICT',
  INVALID_INPUT: 'BAD_REQUEST',
  FORBIDDEN: 'FORBIDDEN',
} as const

/** Runs a canonical connector write and maps its refusals onto tRPC errors. */
async function connectorAction<T>(step: () => T | Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    if (error instanceof LiveDataConnectorActionError)
      throw new TRPCError({ code: ACTION_ERROR_CODE[error.code], message: error.message })
    if (error instanceof LiveDataEndpointError)
      throw new TRPCError({ code: 'BAD_REQUEST', message: error.message })
    throw error
  }
}

function actor(ctx: { session: { userId: string; role: string } }) {
  return { id: ctx.session.userId, role: ctx.session.role }
}

export const liveDataRouter = router({
  /** The three concepts the operator can inspect: general knowledge, open web, live connectors. */
  policy: tenantProcedure.input(LiveDataPolicyInput).query(async ({ ctx, input }) => {
    return resolveGuestKnowledgePolicy(ctx.db, {
      tenantId: ctx.session.activeTenantId,
      venueId: input.venueId,
    })
  }),

  list: tenantProcedure.input(ListLiveDataConnectorsInput).query(async ({ ctx, input }) => {
    const rows = await ctx.db.liveDataConnector.findMany({
      where: {
        tenantId: ctx.session.activeTenantId,
        venueId: input.venueId,
        provider: { not: 'source_connection_v1' },
      },
      select: liveDataConnectorSelect,
      orderBy: { resourceLabel: 'asc' },
      take: LIVE_DATA_LIMITS.maxConnectorsPerVenue,
    })
    const now = new Date()
    return rows.map((row) => liveDataConnectorDto(row as LiveDataConnectorRow, now))
  }),

  create: tenantProcedure
    .use(requireRole('MANAGER'))
    .input(CreateLiveDataConnectorInput)
    .mutation(({ ctx, input }) =>
      connectorAction(() => {
        const { venueId, endpointUrl, ...fields } = input
        return createLiveDataConnectorAction(
          {
            tenantId: ctx.session.activeTenantId,
            venueId,
            fields: { ...fields, endpoint: checkedLiveDataEndpoint(endpointUrl) },
            actor: actor(ctx),
          },
          ctx.db,
        )
      }),
    ),

  update: tenantProcedure
    .use(requireRole('MANAGER'))
    .input(UpdateLiveDataConnectorInput)
    .mutation(({ ctx, input }) =>
      connectorAction(async () => {
        const { connectorId, endpointUrl, ...changes } = input
        const result = await updateLiveDataConnectorAction(
          {
            tenantId: ctx.session.activeTenantId,
            connectorId,
            changes: {
              ...Object.fromEntries(
                Object.entries(changes).filter(([, value]) => value !== undefined),
              ),
              ...(endpointUrl !== undefined
                ? { endpoint: checkedLiveDataEndpoint(endpointUrl) }
                : {}),
            },
            actor: actor(ctx),
          },
          ctx.db,
        )
        return { id: result.id }
      }),
    ),

  enable: tenantProcedure
    .use(requireRole('MANAGER'))
    .input(LiveDataConnectorIdInput)
    .mutation(({ ctx, input }) =>
      connectorAction(() =>
        setLiveDataConnectorEnabledAction(
          {
            tenantId: ctx.session.activeTenantId,
            connectorId: input.connectorId,
            enabled: true,
            actor: actor(ctx),
          },
          ctx.db,
        ),
      ),
    ),

  /** Disabling stops scheduled fetches and removes the connector from guest answers at once. */
  disable: tenantProcedure
    .use(requireRole('MANAGER'))
    .input(LiveDataConnectorIdInput)
    .mutation(({ ctx, input }) =>
      connectorAction(() =>
        setLiveDataConnectorEnabledAction(
          {
            tenantId: ctx.session.activeTenantId,
            connectorId: input.connectorId,
            enabled: false,
            actor: actor(ctx),
          },
          ctx.db,
        ),
      ),
    ),

  /** Queues one worker-side test fetch; the result lands on the connector (never a guest answer). */
  test: tenantProcedure
    .use(requireRole('MANAGER'))
    .input(LiveDataConnectorIdInput)
    .mutation(async ({ ctx, input }) => {
      const tenantId = ctx.session.activeTenantId
      const existing = await ctx.db.liveDataConnector.findFirst({
        where: { id: input.connectorId, tenantId },
        select: { id: true, venueId: true, lastTestAt: true, provider: true },
      })
      if (!existing) throw new TRPCError({ code: 'NOT_FOUND', message: 'Connector not found.' })
      if (existing.provider === 'source_connection_v1') {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Use source connection preview to test this source.',
        })
      }
      const now = new Date()
      if (
        existing.lastTestAt &&
        now.getTime() - existing.lastTestAt.getTime() < LIVE_DATA_LIMITS.testCooldownSeconds * 1000
      ) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: `Wait ${LIVE_DATA_LIMITS.testCooldownSeconds} seconds between tests.`,
        })
      }
      await writeAuditLogStrict(
        {
          tenantId,
          actorId: ctx.session.userId,
          actorRole: ctx.session.role,
          action: 'live-data-connector.test-requested',
          targetType: 'LiveDataConnector',
          targetId: existing.id,
          afterState: { venueId: existing.venueId },
        },
        ctx.db,
      )
      await enqueueLiveDataPoll(
        { tenantId, venueId: existing.venueId, connectorId: existing.id, mode: 'test' },
        now,
      )
      return { id: existing.id, queued: true }
    }),
})
