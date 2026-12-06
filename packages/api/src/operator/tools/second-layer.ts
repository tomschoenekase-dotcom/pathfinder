import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'

import { assertVenueInGrant, OperatorNotFoundError } from '../grants'
import type { OperatorReadTool } from '../registry'

/** The employee assistant state, without the link: the client sees the link in their portal. */
const venuesGetSecondLayer: OperatorReadTool = {
  name: 'venues.get_second_layer',
  capability: 'venues:read',
  async handler(raw, context) {
    const input = OPERATOR_MCP_INPUTS['venues.get_second_layer'].parse(raw)
    await assertVenueInGrant(context.grant, input.tenantId, input.venueId, context.database)
    const venue = await context.database.venue.findFirst({
      where: { id: input.venueId, tenantId: input.tenantId },
      select: {
        secondLayerEnabled: true,
        secondLayerLabel: true,
        secondLayerAccessKey: true,
        updatedAt: true,
      },
    })
    if (!venue) throw new OperatorNotFoundError()
    return {
      tenantId: input.tenantId,
      venueId: input.venueId,
      enabled: venue.secondLayerEnabled,
      label: venue.secondLayerLabel,
      employeeLinkIssued: venue.secondLayerEnabled && venue.secondLayerAccessKey !== null,
      updatedAt: venue.updatedAt.toISOString(),
    }
  },
}

export const secondLayerReadTools: readonly OperatorReadTool[] = [venuesGetSecondLayer]
