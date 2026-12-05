import { assertGuestRuntimeOptions, GuestRuntimeOptionError } from '@pathfinder/ai'
import type { JsonValue } from '@pathfinder/contracts/mcp-v0'
import {
  OPERATOR_MCP_INPUTS,
  type GuideSettingKey,
  type GuideSettingScope,
} from '@pathfinder/contracts/operator-mcp'
import {
  AiConfigurationActionError,
  resetAiWorkloadConfigurationOverrideAction,
  saveAiWorkloadConfigurationOverrideAction,
  type AiConfigurationScope,
} from '@pathfinder/db'

import { assertVenueInGrant, OperatorCapabilityError, OperatorNotFoundError } from '../grants'
import {
  GUEST_CHAT_WORKLOAD,
  guestModelAvailable,
  guestModelVersion,
  liveOverrideValues,
  readGuestModelState,
  readGuideLayerOverride,
  type GuestModelOverrideRow,
} from '../guest-model'
import {
  OperatorStaleError,
  type OperatorApplyContext,
  type OperatorKindContext,
  type OperatorProposalKind,
  type StoredOperatorProposal,
} from '../proposals'
import { operatorReason } from './shared'

/**
 * Guide settings (model, Fast, reasoning) written as one revision of one layer: a venue, every
 * venue of a client, or the Torchiko default for all venues. Every layer is the same override row
 * the admin dashboard and the visitor chat model tools use, written through the same canonical save
 * action, so each setting keeps a single authoritative value per layer. This module adds
 * validation, plain wording and revert.
 */

const setInput = OPERATOR_MCP_INPUTS['guide.propose_settings']
const resetInput = OPERATOR_MCP_INPUTS['guide.propose_reset']
type SetArgs = ReturnType<typeof setInput.parse>
type ResetArgs = ReturnType<typeof resetInput.parse>
type LayerArgs = Readonly<{
  tenantId: string
  venueId: string
  scope?: GuideSettingScope | undefined
  expectedRevision?: number | null | undefined
}>

type LayerValues = ReturnType<typeof liveOverrideValues>

const FIELD_FOR_SETTING = {
  model: 'primaryModelKey',
  fast: 'serviceTier',
  reasoning: 'reasoningEffort',
} as const satisfies Record<GuideSettingKey, keyof LayerValues>

const SCOPE_WORDS: Record<GuideSettingScope, string> = {
  venue: 'this venue',
  client: 'every venue of this client',
  all_venues: 'every venue (Torchiko default)',
}

/** A requested combination the resulting model cannot run; nothing was saved. */
export class GuideSettingsUnsupportedError extends Error {
  readonly code = 'UNSUPPORTED_COMBINATION'
  readonly provedNoEffect = true
}

export function guideLayerScope(args: LayerArgs): AiConfigurationScope {
  switch (args.scope ?? 'venue') {
    case 'all_venues':
      return { level: 'WORKLOAD', workloadId: GUEST_CHAT_WORKLOAD }
    case 'client':
      return { level: 'CLIENT', tenantId: args.tenantId, workloadId: GUEST_CHAT_WORKLOAD }
    default:
      return {
        level: 'VENUE',
        tenantId: args.tenantId,
        venueId: args.venueId,
        workloadId: GUEST_CHAT_WORKLOAD,
      }
  }
}

async function guard<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    if (error instanceof AiConfigurationActionError) {
      if (error.code === 'CONFLICT') throw new OperatorStaleError(error.message)
      if (error.code === 'NOT_FOUND') throw new OperatorNotFoundError()
      Object.assign(error, { provedNoEffect: true })
    }
    throw error
  }
}

function liveValues(row: GuestModelOverrideRow | null): LayerValues | null {
  return row && !row.isTombstone && row.enabled ? liveOverrideValues(row) : null
}

type GuideSnapshot = {
  venueId: string
  scope: GuideSettingScope
  revision: number | null
  /** The layer's own stored values (what a revert restores). Null = nothing live at that layer. */
  layerValues: LayerValues | null
  effective: { modelKey: string; serviceTier: string | null; reasoningEffort: string | null }
}

async function snapshot(database: OperatorKindContext['database'], args: LayerArgs) {
  const scope = args.scope ?? 'venue'
  const [{ effective }, row] = await Promise.all([
    readGuestModelState(database, args.tenantId, args.venueId),
    readGuideLayerOverride(database, guideLayerScope(args)),
  ])
  return {
    venueId: args.venueId,
    scope,
    revision: row?.revision ?? null,
    layerValues: liveValues(row),
    effective: {
      modelKey: effective.primaryModelKey,
      serviceTier: effective.serviceTier,
      reasoningEffort: effective.reasoningEffort,
    },
  } satisfies GuideSnapshot
}

const sharedTarget = {
  target: (args: LayerArgs) => ({ tenantId: args.tenantId, venueId: args.venueId }),
  targetVersion: async (args: LayerArgs) =>
    args.expectedRevision === undefined ? null : guestModelVersion(args.expectedRevision),
  currentVersion: async (args: LayerArgs, context: OperatorKindContext) =>
    guestModelVersion(
      (await readGuideLayerOverride(context.database, guideLayerScope(args)))?.revision ?? null,
    ),
  snapshot: async (args: LayerArgs, context: OperatorKindContext) =>
    (await snapshot(context.database, args)) as unknown as JsonValue,
}

async function authorizeLayer(args: LayerArgs, context: OperatorKindContext) {
  await assertVenueInGrant(context.grant, args.tenantId, args.venueId, context.database)
  if ((args.scope ?? 'venue') === 'all_venues' && !context.grant.allTenants)
    // A Torchiko-wide default changes every tenant's venues, so it needs an all-tenant grant.
    throw new OperatorCapabilityError()
}

/**
 * Checks a layer's resulting stored values against the model they will run on. Values inherited
 * from other layers are not checked here: the resolver already falls back to the model's own value
 * when an inherited one does not fit, so they can never break visitor chat.
 */
export function validateGuideValues(values: LayerValues, effectiveModelKey: string): void {
  const modelKey = values.primaryModelKey ?? effectiveModelKey
  try {
    assertGuestRuntimeOptions(modelKey, {
      ...(values.serviceTier !== undefined ? { serviceTier: values.serviceTier } : {}),
      ...(values.reasoningEffort !== undefined ? { reasoningEffort: values.reasoningEffort } : {}),
    })
  } catch (error) {
    if (error instanceof GuestRuntimeOptionError)
      throw new GuideSettingsUnsupportedError(error.message)
    throw error
  }
}

/** A layer's values after applying a change request, before validation. */
export function nextGuideValues(
  current: LayerValues,
  args: Pick<SetArgs, 'model' | 'fast' | 'reasoning'>,
) {
  const next: LayerValues = { ...current }
  if (args.model !== undefined) next.primaryModelKey = args.model
  if (args.fast !== undefined) next.serviceTier = args.fast ? 'fast' : 'standard'
  if (args.reasoning !== undefined) next.reasoningEffort = args.reasoning
  return next
}

function withoutSettings(values: LayerValues, settings: readonly GuideSettingKey[]): LayerValues {
  const next: Record<string, unknown> = { ...values }
  for (const setting of settings) delete next[FIELD_FOR_SETTING[setting]]
  return next as LayerValues
}

function describeChange(args: Pick<SetArgs, 'model' | 'fast' | 'reasoning'>): string[] {
  return [
    ...(args.model !== undefined ? [`model → ${args.model}`] : []),
    ...(args.fast !== undefined ? [`Fast → ${args.fast ? 'on' : 'off'}`] : []),
    ...(args.reasoning !== undefined ? [`reasoning → ${args.reasoning}`] : []),
  ]
}

async function writeLayerValues(
  context: OperatorApplyContext,
  args: LayerArgs,
  expectedRevision: number | null,
  values: LayerValues,
  reason: string,
) {
  const scope = guideLayerScope(args)
  if (Object.keys(values).length === 0) {
    if (expectedRevision === null) return null
    return guard(() =>
      resetAiWorkloadConfigurationOverrideAction(
        { scope, actor: context.actor, expectedRevision, reason },
        context.database,
      ),
    )
  }
  return guard(() =>
    saveAiWorkloadConfigurationOverrideAction(
      {
        scope,
        actor: context.actor,
        expectedRevision,
        enabled: true,
        values,
        // This proposal is the explicit, scoped approval for exactly these values.
        unsafeChangesEnabled: true,
        reason,
      },
      context.database,
    ),
  )
}

async function outcome(
  context: OperatorApplyContext,
  args: LayerArgs,
  result: Record<string, JsonValue>,
) {
  const after = await snapshot(context.database, args)
  return {
    result: {
      venueId: args.venueId,
      scope: after.scope,
      appliesTo: SCOPE_WORDS[after.scope],
      ...result,
      effective: after.effective,
      appliesFrom: 'the next visitor message, including open conversations',
    },
    after: after as unknown as JsonValue,
  }
}

async function readLayer(context: OperatorKindContext, args: LayerArgs) {
  const [{ effective }, row] = await Promise.all([
    readGuestModelState(context.database, args.tenantId, args.venueId),
    readGuideLayerOverride(context.database, guideLayerScope(args)),
  ])
  if (args.expectedRevision !== undefined && (row?.revision ?? null) !== args.expectedRevision)
    throw new OperatorStaleError('Guide settings changed since they were read; read them again.')
  return { effective, row, current: liveValues(row) ?? {} }
}

/** Restores a layer's values from before an applied change, if nothing changed since. */
async function revertGuide(original: StoredOperatorProposal, context: OperatorApplyContext) {
  const before = original.beforeSnapshot as GuideSnapshot | null
  const after = original.afterSnapshot as GuideSnapshot | null
  if (!before || !after || !original.targetTenantId || !original.targetVenueId)
    throw new OperatorStaleError('The original snapshot is incomplete.')
  const args: LayerArgs = {
    tenantId: original.targetTenantId,
    venueId: original.targetVenueId,
    scope: after.scope ?? 'venue',
  }
  const row = await readGuideLayerOverride(context.database, guideLayerScope(args))
  if ((row?.revision ?? null) !== after.revision)
    throw new OperatorStaleError(
      'Guide settings changed after this proposal; read them and change them directly instead.',
    )
  const saved = await writeLayerValues(
    context,
    args,
    row?.revision ?? null,
    before.layerValues ?? {},
    `${operatorReason(context.proposalId)}: revert ${original.id}`,
  )
  return outcome(context, args, { reverted: original.id, revision: saved?.revision ?? null })
}

export const guideSettingsKind: OperatorProposalKind<SetArgs> = {
  kind: 'guide.settings',
  tool: 'guide.propose_settings',
  capability: 'venues:propose',
  parse: (raw) => setInput.parse(raw),
  ...sharedTarget,
  authorize: async (args, context) => {
    await authorizeLayer(args, context)
    if (args.model !== undefined && !guestModelAvailable(args.model))
      throw new GuideSettingsUnsupportedError(
        `This deployment has no provider key for ${args.model}; choose an available model.`,
      )
    // Refuse an unsupported combination before a proposal is recorded.
    const { effective, current } = await readLayer(context, {
      ...args,
      expectedRevision: undefined,
    })
    validateGuideValues(nextGuideValues(current, args), effective.primaryModelKey)
  },
  describe: (args) => ({
    title: `Change guide settings for ${SCOPE_WORDS[args.scope]}`,
    lines: [
      ...describeChange(args),
      ...(args.reason ? [`reason → ${JSON.stringify(args.reason)}`] : []),
    ],
  }),
  apply: async (args, context) => {
    const { effective, row, current } = await readLayer(context, args)
    const next = nextGuideValues(current, args)
    validateGuideValues(next, effective.primaryModelKey)
    if (liveValues(row) && JSON.stringify(next) === JSON.stringify(current))
      return outcome(context, args, { changed: false, revision: row?.revision ?? null })
    const saved = await writeLayerValues(
      context,
      args,
      row?.revision ?? null,
      next,
      `${operatorReason(context.proposalId)}: ${args.reason ?? describeChange(args).join(', ')}`,
    )
    return outcome(context, args, { changed: true, revision: saved?.revision ?? null })
  },
  revert: revertGuide,
}

export const guideSettingsResetKind: OperatorProposalKind<ResetArgs> = {
  kind: 'guide.settings-reset',
  tool: 'guide.propose_reset',
  capability: 'venues:propose',
  parse: (raw) => resetInput.parse(raw),
  ...sharedTarget,
  // A value left after resetting this layer's model is checked against the current model; if the
  // inherited model cannot run it, the resolver uses that model's own value (never a failure).
  authorize: async (args, context) => {
    await authorizeLayer(args, context)
    const { effective, current } = await readLayer(context, {
      ...args,
      expectedRevision: undefined,
    })
    validateGuideValues(withoutSettings(current, args.settings), effective.primaryModelKey)
  },
  describe: (args) => ({
    title: `Reset guide settings for ${SCOPE_WORDS[args.scope]}`,
    lines: [
      ...args.settings.map((setting) => `${setting} → inherited default`),
      ...(args.reason ? [`reason → ${JSON.stringify(args.reason)}`] : []),
    ],
  }),
  apply: async (args, context) => {
    const { effective, row, current } = await readLayer(context, args)
    const next = withoutSettings(current, args.settings)
    if (!row || Object.keys(next).length === Object.keys(current).length)
      return outcome(context, args, { changed: false, revision: row?.revision ?? null })
    validateGuideValues(next, effective.primaryModelKey)
    const saved = await writeLayerValues(
      context,
      args,
      row.revision,
      next,
      `${operatorReason(context.proposalId)}: ${args.reason ?? `reset ${args.settings.join(', ')}`}`,
    )
    return outcome(context, args, { changed: true, revision: saved?.revision ?? null })
  },
  revert: revertGuide,
}

export const GUIDE_SETTINGS_KINDS = [guideSettingsKind, guideSettingsResetKind] as const
