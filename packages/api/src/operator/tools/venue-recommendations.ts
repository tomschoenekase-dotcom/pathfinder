import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'
import { recommendationPolicySelect } from '@pathfinder/db'

import { assertVenueInGrant, OperatorNotFoundError } from '../grants'
import type { OperatorReadTool } from '../registry'

const ITEM_LIMIT = 100

const venuesGetRecommendations: OperatorReadTool = {
  name: 'venues.get_recommendations',
  capability: 'venues:read',
  async handler(raw, context) {
    const input = OPERATOR_MCP_INPUTS['venues.get_recommendations'].parse(raw)
    await assertVenueInGrant(context.grant, input.tenantId, input.venueId, context.database)
    const scope = { tenantId: input.tenantId, venueId: input.venueId }
    const database = context.database
    const [venue, policy, items, priorities] = await Promise.all([
      database.venue.findFirst({
        where: { id: input.venueId, tenantId: input.tenantId },
        select: { name: true },
      }),
      database.venueRecommendationPolicy.findFirst({
        where: scope,
        select: recommendationPolicySelect,
      }),
      database.venueCatalogItem.findMany({
        where: scope,
        orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }, { id: 'asc' }],
        take: ITEM_LIMIT + 1,
        select: {
          id: true,
          name: true,
          category: true,
          availability: true,
          archivedAt: true,
          lastVerifiedAt: true,
        },
      }),
      database.venueCatalogItemPriority.findMany({
        where: scope,
        select: { itemId: true, priority: true },
      }),
    ])
    if (!venue) throw new OperatorNotFoundError()
    const priorityByItem = new Map(priorities.map((row) => [row.itemId, row.priority]))
    const now = context.now
    return {
      tenantId: input.tenantId,
      venueId: input.venueId,
      venueName: venue.name,
      policy: policy
        ? {
            version: policy.version,
            enabled: policy.enabled,
            maxBoost: policy.maxBoost,
            maxUnsolicitedPerSession: policy.maxUnsolicitedPerSession,
            factMaxAgeDays: policy.factMaxAgeDays,
            availabilityMaxAgeHours: policy.availabilityMaxAgeHours,
            expiresAt: policy.expiresAt?.toISOString() ?? null,
            expired: policy.expiresAt !== null && policy.expiresAt.getTime() <= now.getTime(),
            ownerLabel: policy.ownerLabel,
            updatedAt: policy.updatedAt.toISOString(),
          }
        : null,
      items: items.slice(0, ITEM_LIMIT).map((item) => ({
        itemId: item.id,
        name: item.name,
        category: String(item.category),
        availability: String(item.availability),
        archived: item.archivedAt !== null,
        commercialPriority: priorityByItem.get(item.id) ?? 'NORMAL',
        lastVerifiedAt: item.lastVerifiedAt?.toISOString() ?? null,
      })),
      truncated: items.length > ITEM_LIMIT,
      howToChange: [
        'venues.propose_recommendation_policy turns recommendations on or off and sets the limits; pass policy.version as expectedVersion (null when policy is null).',
        'venues.propose_catalog_priority sets one active item to LOW, NORMAL or HIGH. Visitors never see it.',
        'Item facts (price, availability, allergens) are edited in the dashboard Recommendations panel.',
        'operator.propose_revert undoes either change.',
      ],
    }
  },
}

export const venueRecommendationReadTools: readonly OperatorReadTool[] = [venuesGetRecommendations]
