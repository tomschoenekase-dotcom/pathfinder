import { z } from 'zod'

import {
  LIVE_DATA_KINDS,
  LIVE_DATA_LIMITS,
  liveDataConnectorFieldSchemas,
} from '@pathfinder/contracts/live-data'

const identifier = z.string().trim().min(1).max(191)

export const LiveDataKindInput = z.enum(LIVE_DATA_KINDS)

const connectorFields = {
  ...liveDataConnectorFieldSchemas,
  pollIntervalSeconds: liveDataConnectorFieldSchemas.pollIntervalSeconds.default(
    LIVE_DATA_LIMITS.defaultPollIntervalSeconds,
  ),
  freshnessBudgetSeconds: liveDataConnectorFieldSchemas.freshnessBudgetSeconds.default(
    LIVE_DATA_LIMITS.defaultFreshnessBudgetSeconds,
  ),
}

export const ListLiveDataConnectorsInput = z.object({ venueId: identifier }).strict()
export const LiveDataPolicyInput = z.object({ venueId: identifier }).strict()

export const CreateLiveDataConnectorInput = z
  .object({ venueId: identifier, ...connectorFields })
  .strict()
  .refine((value) => value.freshnessBudgetSeconds >= value.pollIntervalSeconds, {
    path: ['freshnessBudgetSeconds'],
    message: 'The freshness budget must be at least the poll interval.',
  })

export const UpdateLiveDataConnectorInput = z
  .object({
    connectorId: identifier,
    name: connectorFields.name.optional(),
    provider: connectorFields.provider.optional(),
    resourceLabel: connectorFields.resourceLabel.optional(),
    endpointUrl: connectorFields.endpointUrl.optional(),
    mapping: connectorFields.mapping.optional(),
    pollIntervalSeconds: connectorFields.pollIntervalSeconds.optional(),
    freshnessBudgetSeconds: connectorFields.freshnessBudgetSeconds.optional(),
    timezone: connectorFields.timezone.optional(),
  })
  .strict()

export const LiveDataConnectorIdInput = z.object({ connectorId: identifier }).strict()
