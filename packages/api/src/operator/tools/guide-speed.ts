import { OPERATOR_MCP_INPUTS } from '@pathfinder/contracts/operator-mcp'
import { z } from 'zod'

import { assertVenueInGrant } from '../grants'
import type { OperatorReadTool } from '../registry'

/**
 * Answer speed for one venue, from the stage timings every completed visitor answer records on its
 * `message.received` event. Percentiles are computed here over the newest answers in the window,
 * so this needs no raw SQL and stays on the (tenant, venue, occurredAt) index.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_WINDOW_MS = 7 * DAY_MS
const MAX_WINDOW_MS = 31 * DAY_MS
export const GUIDE_SPEED_MAX_MEASURED = 5000

/** Timing keys written by the chat router, in the order a turn runs them. */
export const GUIDE_SPEED_STAGES = [
  'requestFirstTextMs',
  'totalMs',
  'providerFirstTextMs',
  'admissionMs',
  'rateLimitMs',
  'reservationMs',
  'claimMs',
  'configurationMs',
  'turnSetupMs',
  'preEmbeddingMs',
  'embeddingMs',
  'retrievalMs',
  'promptAssemblyMs',
  'modelMs',
  'persistenceMs',
] as const

type StageSummary = { samples: number; p50: number; p90: number; max: number }

/** Nearest-rank percentile over an ascending list. */
function percentile(sorted: number[], fraction: number): number {
  const rank = Math.max(1, Math.ceil(fraction * sorted.length))
  return sorted[rank - 1]!
}

export function summarizeStage(values: number[]): StageSummary | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return {
    samples: sorted.length,
    p50: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    max: sorted[sorted.length - 1]!,
  }
}

const MAX_SETTINGS_GROUPS = 10

function text(metadata: Record<string, unknown>, key: string, max: number): string | null {
  const value = metadata[key]
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null
}

type SettingsGroup = {
  settingsRevision: string | null
  model: string | null
  requestedServiceTier: string | null
  requestedReasoningEffort: string | null
  answers: number
  firstAt: Date
  lastAt: Date
  requestFirstTextMs: number[]
  totalMs: number[]
}

function timing(metadata: Record<string, unknown>, key: string): number | null {
  const value = metadata[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

const guideGetSpeed: OperatorReadTool = {
  name: 'guide.get_speed',
  capability: 'venues:read',
  async handler(raw, context) {
    const input = OPERATOR_MCP_INPUTS['guide.get_speed'].parse(raw)
    await assertVenueInGrant(context.grant, input.tenantId, input.venueId, context.database)
    const to = input.to ? new Date(input.to) : context.now
    const from = input.from ? new Date(input.from) : new Date(to.getTime() - DEFAULT_WINDOW_MS)
    const span = to.getTime() - from.getTime()
    if (span <= 0 || span > MAX_WINDOW_MS) {
      // One end given alone is checked here, against the resolved other end.
      throw new z.ZodError([
        {
          code: 'custom',
          path: ['from'],
          message: 'The window must be positive and at most 31 days.',
        },
      ])
    }
    const where = {
      tenantId: input.tenantId,
      venueId: input.venueId,
      eventType: 'message.received',
      occurredAt: { gte: from, lt: to },
    }
    const [answers, rows] = await Promise.all([
      context.database.analyticsEvent.count({ where }),
      context.database.analyticsEvent.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        take: GUIDE_SPEED_MAX_MEASURED,
        select: { metadata: true, occurredAt: true },
      }),
    ])

    const values = new Map<string, number[]>(GUIDE_SPEED_STAGES.map((stage) => [stage, []]))
    const groups = new Map<string, SettingsGroup>()
    let firstTurns = 0
    let fallbacks = 0
    for (const row of rows) {
      const metadata =
        row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>)
          : {}
      if (metadata.firstTurn === true) firstTurns += 1
      if (metadata.fallback === true) fallbacks += 1
      for (const stage of GUIDE_SPEED_STAGES) {
        const value = timing(metadata, stage)
        if (value !== null) values.get(stage)!.push(value)
      }
      const settings = {
        settingsRevision: text(metadata, 'settingsRevision', 200),
        model: text(metadata, 'model', 200),
        requestedServiceTier: text(metadata, 'requestedServiceTier', 40),
        requestedReasoningEffort: text(metadata, 'requestedReasoningEffort', 40),
      }
      const key = JSON.stringify(settings)
      const group = groups.get(key) ?? {
        ...settings,
        answers: 0,
        firstAt: row.occurredAt,
        lastAt: row.occurredAt,
        requestFirstTextMs: [],
        totalMs: [],
      }
      group.answers += 1
      if (row.occurredAt < group.firstAt) group.firstAt = row.occurredAt
      if (row.occurredAt > group.lastAt) group.lastAt = row.occurredAt
      const firstText = timing(metadata, 'requestFirstTextMs')
      if (firstText !== null) group.requestFirstTextMs.push(firstText)
      const total = timing(metadata, 'totalMs')
      if (total !== null) group.totalMs.push(total)
      groups.set(key, group)
    }

    return {
      tenantId: input.tenantId,
      venueId: input.venueId,
      from: from.toISOString(),
      to: to.toISOString(),
      answers,
      measured: rows.length,
      firstTurns,
      fallbacks,
      bySettings: [...groups.values()]
        .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime())
        .slice(0, MAX_SETTINGS_GROUPS)
        .map((group) => ({
          settingsRevision: group.settingsRevision,
          model: group.model,
          requestedServiceTier: group.requestedServiceTier,
          requestedReasoningEffort: group.requestedReasoningEffort,
          answers: group.answers,
          firstAt: group.firstAt.toISOString(),
          lastAt: group.lastAt.toISOString(),
          requestFirstTextMs: summarizeStage(group.requestFirstTextMs),
          totalMs: summarizeStage(group.totalMs),
        })),
      stages: Object.fromEntries(
        GUIDE_SPEED_STAGES.map((stage) => [stage, summarizeStage(values.get(stage)!)]),
      ),
    }
  },
}

export const guideSpeedReadTools: readonly OperatorReadTool[] = [guideGetSpeed]
