import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'

import type { OperatorDatabase } from '../audit'
import { assertVenueInGrant } from '../grants'
import type { OperatorReadTool } from '../registry'
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  OperatorInvalidCursorError,
  pageResult,
} from './page'

/**
 * A venue's audit trail across every writer (dashboard, MCP, platform). AuditLog has no venue
 * column, so rows are read by tenant and target type and kept when the target belongs to the
 * venue. Only field names leave this tool: states can hold personal data, and network details
 * (IP address, user agent) are never selected.
 */

type Owner = { id: string; venueId: string | null }
type OwnerLookup = (database: OperatorDatabase, tenantId: string, ids: string[]) => Promise<Owner[]>
type OwnerDelegate = {
  findMany(args: {
    where: { tenantId: string; id: { in: string[] } }
    select: { id: true; venueId: true }
  }): Promise<Owner[]>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

/** `uuid`: the table keys on a uuid column, so a malformed id must never reach the query. */
function owned(uuid: boolean, delegate: (database: OperatorDatabase) => OwnerDelegate) {
  const lookup: OwnerLookup = (database, tenantId, ids) =>
    delegate(database).findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, venueId: true },
    })
  return { uuid, lookup }
}

/**
 * Venue-owned target types and how to find each record's venue: content, configuration and the
 * venue's own work. Visitor sessions, evaluation and agent internals, billing and CRM records are
 * deliberately left out.
 */
const OWNERS: Readonly<Record<string, { uuid: boolean; lookup: OwnerLookup }>> = {
  Place: owned(false, (d) => d.place),
  OperationalUpdate: owned(false, (d) => d.operationalUpdate),
  LiveDataConnector: owned(false, (d) => d.liveDataConnector),
  VenueCatalogItem: owned(false, (d) => d.venueCatalogItem),
  VenueKnowledgeEntry: owned(false, (d) => d.venueKnowledgeEntry),
  VenuePackage: owned(false, (d) => d.venuePackage),
  ContentModuleIdentity: owned(false, (d) => d.contentModuleIdentity),
  VenueBotConfiguration: owned(false, (d) => d.venueBotConfiguration),
  VenueRecommendationPolicy: owned(false, (d) => d.venueRecommendationPolicy),
  VenueReportConfiguration: owned(false, (d) => d.venueReportConfiguration),
  VenueSource: owned(false, (d) => d.venueSource),
  VenueWebsiteOrigin: owned(false, (d) => d.venueWebsiteOrigin),
  PersonalityProfile: owned(false, (d) => d.personalityProfile),
  CustomCharacter: owned(false, (d) => d.customCharacter),
  IntakeUpload: owned(false, (d) => d.intakeUpload),
  SupportRequest: owned(false, (d) => d.supportRequest),
  AgentRoutine: owned(false, (d) => d.agentRoutine),
  OnboardingQuestionLink: owned(false, (d) => d.onboardingQuestionLink),
  WeeklyReport: owned(false, (d) => d.weeklyReport),
  MediaIngestionProject: owned(false, (d) => d.mediaIngestionProject),
  VenueFloor: owned(true, (d) => d.venueFloor),
  VenueLocation: owned(true, (d) => d.venueLocation),
  VenueLocationConnection: owned(true, (d) => d.venueLocationConnection),
  VenueMediaAsset: owned(true, (d) => d.venueMediaAsset),
  VenueMediaDerivative: owned(true, (d) => d.venueMediaDerivative),
  KnowledgeChangeProposal: owned(true, (d) => d.knowledgeChangeProposal),
  NativeVenueDeploymentRelease: owned(true, (d) => d.nativeVenueDeploymentRelease),
}

/** Target types whose audit rows use the venue id itself as targetId. */
const VENUE_KEYED = new Set(['Venue', 'VenueDistribution'])

export const VENUE_AUDIT_TARGET_TYPES = [...VENUE_KEYED, ...Object.keys(OWNERS)]

const BATCH = 100
/** Rows read per call at most; a sparse venue in a busy tenant pages instead of scanning forever. */
const MAX_SCANNED = 500
const MAX_FIELDS = 50
const FIELD_NAME = /^[A-Za-z0-9_.-]{1,80}$/u

type AuditRow = {
  id: string
  createdAt: Date
  action: string
  targetType: string
  targetId: string
  actorType: 'HUMAN' | 'AGENT' | 'SYSTEM' | 'INTEGRATION'
  actorId: string
  actorRole: string
  beforeState: unknown
  afterState: unknown
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Top-level keys whose values differ between the two states; values are never returned. */
export function changedFieldNames(before: unknown, after: unknown): string[] {
  const a = record(before) ?? {}
  const b = record(after) ?? {}
  const names: string[] = []
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!FIELD_NAME.test(key)) continue
    if (JSON.stringify(a[key]) === JSON.stringify(b[key])) continue
    names.push(key)
    if (names.length === MAX_FIELDS) break
  }
  return names
}

function recordsVenue(row: AuditRow, venueId: string): boolean {
  return record(row.beforeState)?.venueId === venueId || record(row.afterState)?.venueId === venueId
}

/** Which rows of one batch belong to the venue, and which of those name a record now gone. */
async function venueRows(
  database: OperatorDatabase,
  tenantId: string,
  venueId: string,
  rows: AuditRow[],
): Promise<Map<string, { deleted: boolean }>> {
  const kept = new Map<string, { deleted: boolean }>()
  const byType = new Map<string, AuditRow[]>()
  for (const row of rows) {
    if (VENUE_KEYED.has(row.targetType)) {
      if (row.targetId === venueId) kept.set(row.id, { deleted: false })
      continue
    }
    byType.set(row.targetType, [...(byType.get(row.targetType) ?? []), row])
  }
  await Promise.all(
    [...byType].map(async ([type, typed]) => {
      const owner = OWNERS[type]
      if (!owner) return
      const ids = [...new Set(typed.map((row) => row.targetId))].filter(
        (id) => !owner.uuid || UUID.test(id),
      )
      const found = new Map(
        (ids.length ? await owner.lookup(database, tenantId, ids) : []).map((row) => [
          row.id,
          row.venueId,
        ]),
      )
      for (const row of typed) {
        const current = found.get(row.targetId)
        if (current === venueId) kept.set(row.id, { deleted: false })
        // Deleted records are matched by the venue their own audit state recorded.
        else if (current === undefined && recordsVenue(row, venueId)) {
          kept.set(row.id, { deleted: true })
        }
      }
    }),
  )
  return kept
}

const venuesListAuditTrail: OperatorReadTool = {
  name: 'venues.list_audit_trail',
  capability: 'venues:read',
  async handler(raw, context) {
    const input = OPERATOR_MCP_INPUTS['venues.list_audit_trail'].parse(raw)
    await assertVenueInGrant(context.grant, input.tenantId, input.venueId, context.database)
    const baseWhere = {
      tenantId: input.tenantId,
      targetType: { in: VENUE_AUDIT_TARGET_TYPES },
    }
    let position = input.cursor === undefined ? null : decodeKeysetCursor(input.cursor)
    if (position) {
      const anchor = await context.database.auditLog.findFirst({
        where: { ...baseWhere, id: position.id, createdAt: position.at },
        select: { id: true },
      })
      if (!anchor) throw new OperatorInvalidCursorError()
    }

    const items = []
    let scanned = 0
    let exhausted = false
    while (items.length < input.limit && scanned < MAX_SCANNED) {
      const rows: AuditRow[] = await context.database.auditLog.findMany({
        where: {
          ...baseWhere,
          ...(position
            ? {
                OR: [
                  { createdAt: { lt: position.at } },
                  { createdAt: position.at, id: { lt: position.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: BATCH,
        select: {
          id: true,
          createdAt: true,
          action: true,
          targetType: true,
          targetId: true,
          actorType: true,
          actorId: true,
          actorRole: true,
          beforeState: true,
          afterState: true,
        },
      })
      const kept = await venueRows(context.database, input.tenantId, input.venueId, rows)
      let consumed = 0
      for (const row of rows) {
        consumed += 1
        scanned += 1
        position = { at: row.createdAt, id: row.id }
        const match = kept.get(row.id)
        if (match) {
          items.push({
            id: row.id,
            at: row.createdAt.toISOString(),
            action: row.action.slice(0, 200),
            targetType: row.targetType,
            targetId: row.targetId.slice(0, 200),
            targetGone: match.deleted,
            actor: {
              type: row.actorType,
              id: row.actorId.slice(0, 200),
              role: row.actorRole.slice(0, 80),
            },
            changedFields: changedFieldNames(row.beforeState, row.afterState),
          })
        }
        if (items.length === input.limit) break
      }
      if (rows.length < BATCH && consumed === rows.length) {
        exhausted = true
        break
      }
    }
    return pageResult(
      items,
      exhausted || !position ? null : encodeKeysetCursor(position.at, position.id),
    )
  },
}

export const venueAuditTrailReadTools: readonly OperatorReadTool[] = [venuesListAuditTrail]
