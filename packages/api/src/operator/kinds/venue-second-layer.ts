import type { JsonValue } from '@pathfinder/contracts/mcp-v0'
import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'
import { updateVenueSecondLayerAction, VenueSecondLayerActionError } from '@pathfinder/db'

import type { OperatorDatabase } from '../audit'
import { assertVenueInGrant, OperatorNotFoundError } from '../grants'
import {
  OperatorStaleError,
  type OperatorApplyContext,
  type OperatorKindContext,
  type OperatorProposalKind,
  type StoredOperatorProposal,
} from '../proposals'

/**
 * The employee assistant ("second layer") through the same action for every caller. The link is
 * a credential: it is never returned, snapshotted or described here. Turning the assistant on or
 * off is revertible; a link rotation is not, because an old link never works again.
 */

const input = OPERATOR_MCP_INPUTS['venues.propose_second_layer']
type SecondLayerArgs = ReturnType<typeof input.parse>
type SecondLayerSnapshot = {
  enabled: boolean
  label: string
  employeeLinkIssued: boolean
  updatedAt: string
}

export class SecondLayerInputError extends Error {
  readonly code = 'SECOND_LAYER_INVALID'
}

async function readSecondLayer(
  database: OperatorDatabase,
  tenantId: string,
  venueId: string,
): Promise<SecondLayerSnapshot | null> {
  const venue = await database.venue.findFirst({
    where: { id: venueId, tenantId },
    select: {
      secondLayerEnabled: true,
      secondLayerLabel: true,
      secondLayerAccessKey: true,
      updatedAt: true,
    },
  })
  if (!venue) return null
  return {
    enabled: venue.secondLayerEnabled,
    label: venue.secondLayerLabel,
    employeeLinkIssued: venue.secondLayerEnabled && venue.secondLayerAccessKey !== null,
    updatedAt: venue.updatedAt.toISOString(),
  }
}

async function write(
  context: OperatorApplyContext,
  tenantId: string,
  venueId: string,
  change: { enabled?: boolean; label?: string; rotateLink?: boolean; expectedUpdatedAt: string },
) {
  let outcome
  try {
    outcome = await updateVenueSecondLayerAction(
      {
        tenantId,
        venueId,
        expectedUpdatedAt: new Date(change.expectedUpdatedAt),
        ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
        ...(change.label !== undefined ? { label: change.label } : {}),
        ...(change.rotateLink ? { rotateLink: true } : {}),
        actor: { id: context.actor.id, role: 'PLATFORM_ADMIN' },
      },
      context.database,
    )
  } catch (error) {
    if (error instanceof VenueSecondLayerActionError) {
      if (error.code === 'NOT_FOUND') throw new OperatorNotFoundError()
      if (error.code === 'STALE') throw new OperatorStaleError(error.message)
      throw new SecondLayerInputError(error.message)
    }
    throw error
  }
  const after: SecondLayerSnapshot = {
    enabled: outcome.enabled,
    label: outcome.label,
    employeeLinkIssued: outcome.employeeLinkIssued,
    updatedAt: outcome.updatedAt.toISOString(),
  }
  return {
    result: { venueId, ...after, linkRotated: outcome.linkRotated },
    after: after as unknown as JsonValue,
  }
}

function describeLines(args: SecondLayerArgs): string[] {
  const lines: string[] = []
  if (args.enabled === true) {
    lines.push('A paid entitlement. Staff get a new link to open it, shown in the client portal.')
  }
  if (args.enabled === false) {
    lines.push('The employee link stops working at once. Turning it back on issues a new link.')
  }
  if (args.label !== undefined) lines.push(`Employees will see it as "${args.label}".`)
  if (args.rotateLink) {
    lines.push('The current employee link stops working at once and cannot be restored.')
  }
  return lines
}

function describeTitle(args: SecondLayerArgs): string {
  if (args.enabled === true) return 'Turn the employee assistant on'
  if (args.enabled === false) return 'Turn the employee assistant off'
  if (args.rotateLink) return 'Issue a new employee assistant link'
  return 'Rename the employee assistant'
}

export const venueSecondLayerKind: OperatorProposalKind<SecondLayerArgs> = {
  kind: 'venues.second-layer',
  tool: 'venues.propose_second_layer',
  capability: 'venues:propose',
  parse: (raw) => input.parse(raw),
  target: (args) => ({ tenantId: args.tenantId, venueId: args.venueId }),
  authorize: (args, context: OperatorKindContext) =>
    assertVenueInGrant(context.grant, args.tenantId, args.venueId, context.database),
  targetVersion: async (args) => new Date(args.expectedUpdatedAt).toISOString(),
  currentVersion: async (args, context) =>
    (await readSecondLayer(context.database, args.tenantId, args.venueId))?.updatedAt ?? null,
  describe: (args) => ({ title: describeTitle(args), lines: describeLines(args) }),
  snapshot: async (args, context) =>
    (await readSecondLayer(context.database, args.tenantId, args.venueId)) as unknown as JsonValue,
  apply: (args, context) =>
    write(context, args.tenantId, args.venueId, {
      ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
      ...(args.label !== undefined ? { label: args.label } : {}),
      ...(args.rotateLink ? { rotateLink: true } : {}),
      expectedUpdatedAt: args.expectedUpdatedAt,
    }),
  revert: async (original: StoredOperatorProposal, context) => {
    const args = input.parse(original.args)
    const before = original.beforeSnapshot as SecondLayerSnapshot | null
    const after = original.afterSnapshot as SecondLayerSnapshot | null
    if (!before || !after || !original.targetTenantId || !original.targetVenueId) {
      throw new OperatorStaleError('The original snapshot is incomplete.')
    }
    if (args.enabled === undefined && args.label === undefined) {
      throw new SecondLayerInputError(
        'A new employee link cannot be undone: the old link never works again.',
      )
    }
    return write(context, original.targetTenantId, original.targetVenueId, {
      ...(args.enabled !== undefined ? { enabled: before.enabled } : {}),
      ...(args.label !== undefined ? { label: before.label } : {}),
      expectedUpdatedAt: after.updatedAt,
    })
  },
}
