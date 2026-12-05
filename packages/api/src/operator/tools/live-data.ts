import {
  LIVE_DATA_LIMITS,
  LIVE_DATA_SOURCE_CONNECTION_PROVIDER,
} from '@pathfinder/contracts/live-data'
import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'

import { resolveGuestKnowledgePolicy } from '../../lib/guest-knowledge-policy'
import {
  liveDataConnectorDto,
  liveDataConnectorSelect,
  type LiveDataConnectorRow,
} from '../../lib/live-data-connectors'
import { assertVenueInGrant } from '../grants'
import type { OperatorReadTool } from '../registry'

const iso = (value: Date | null) => value?.toISOString() ?? null

/** The same connector projection the dashboard shows, with dates as ISO strings. */
const venuesGetLiveData: OperatorReadTool = {
  name: 'venues.get_live_data',
  capability: 'venues:read',
  async handler(raw, context) {
    const input = OPERATOR_MCP_INPUTS['venues.get_live_data'].parse(raw)
    await assertVenueInGrant(context.grant, input.tenantId, input.venueId, context.database)
    const scope = { tenantId: input.tenantId, venueId: input.venueId }
    const [policy, rows] = await Promise.all([
      resolveGuestKnowledgePolicy(context.database, scope),
      context.database.liveDataConnector.findMany({
        // Reviewed source connections have their own tools (venues.*_source_connection*).
        where: { ...scope, provider: { not: LIVE_DATA_SOURCE_CONNECTION_PROVIDER } },
        select: liveDataConnectorSelect,
        orderBy: [{ resourceLabel: 'asc' }, { id: 'asc' }],
        take: LIVE_DATA_LIMITS.maxConnectorsPerVenue,
      }),
    ])
    return {
      ...scope,
      policy,
      connectors: rows.map((row) => {
        const dto = liveDataConnectorDto(row as LiveDataConnectorRow, context.now)
        return {
          connectorId: dto.id,
          name: dto.name,
          kind: dto.kind,
          provider: dto.provider,
          resourceId: dto.resourceId,
          resourceLabel: dto.resourceLabel,
          endpointUrl: dto.endpointUrl,
          endpointHost: dto.endpointHost,
          mapping: dto.mapping,
          pollIntervalSeconds: dto.pollIntervalSeconds,
          freshnessBudgetSeconds: dto.freshnessBudgetSeconds,
          timezone: dto.timezone,
          enabled: dto.enabled,
          liveState: dto.liveState,
          liveValues: dto.liveValues,
          observedAt: dto.observedAt,
          lastSuccessAt: iso(dto.lastSuccessAt),
          lastErrorCategory: dto.lastErrorCategory,
          consecutiveFailures: dto.consecutiveFailures,
          lastTest: dto.lastTest
            ? {
                at: dto.lastTest.at.toISOString(),
                outcome: dto.lastTest.outcome,
                errorCategory: dto.lastTest.errorCategory,
                preview: dto.lastTest.preview ?? null,
              }
            : null,
          updatedAt: dto.updatedAt.toISOString(),
        }
      }),
      limits: {
        maxConnectorsPerVenue: LIVE_DATA_LIMITS.maxConnectorsPerVenue,
        minPollIntervalSeconds: LIVE_DATA_LIMITS.minPollIntervalSeconds,
        maxFieldsPerConnector: LIVE_DATA_LIMITS.maxFieldsPerConnector,
      },
    }
  },
}

export const liveDataReadTools: readonly OperatorReadTool[] = [venuesGetLiveData]
