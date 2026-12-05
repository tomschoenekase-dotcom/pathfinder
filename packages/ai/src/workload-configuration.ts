import { createHash } from 'node:crypto'

import { z } from 'zod'

import { AI_EMBEDDING_MODEL_REGISTRY, type AiEmbeddingModelKey } from './embedding-model-registry'
import {
  builtInGuestRuntime,
  guestModelFamilyForKey,
  type GuestReasoningEffort,
  type GuestServiceTier,
} from './guest-model-capabilities'
import { AI_MODEL_REGISTRY, type AiModelKey } from './model-registry'

export const AI_CONFIGURATION_VERSION = 'ai-workload-config-v1' as const

export const AI_PROVIDER_REGISTRY = {
  anthropic: { id: 'anthropic', capabilities: ['TEXT'] },
  deepseek: { id: 'deepseek', capabilities: ['TEXT'] },
  openai: { id: 'openai', capabilities: ['TEXT', 'EMBEDDING'] },
} as const

export type AiProviderId = keyof typeof AI_PROVIDER_REGISTRY
export type AiWorkloadId = AiModelKey | AiEmbeddingModelKey
export type AiModelKind = 'TEXT' | 'EMBEDDING'

export type AiCentralModel = {
  key: AiWorkloadId
  provider: AiProviderId
  model: string
  costTier: 'ECONOMY' | 'STANDARD' | 'PREMIUM'
  kind: AiModelKind
  pricingVersion: string
  pricingUsdPerMillionTokens: Readonly<{
    input: number
    output?: number
    cacheWrite?: number
    cacheRead?: number
  }>
  limits: Readonly<{
    timeoutMs: number
    maxAttempts: number
    maxInputUtf8Bytes: number
    maxBillableInputTokens: number
    maxOutputTokens?: number
    dimensions?: number
  }>
}

const textModels = (
  Object.entries(AI_MODEL_REGISTRY) as [AiModelKey, (typeof AI_MODEL_REGISTRY)[AiModelKey]][]
).map(
  ([key, spec]) =>
    [
      key,
      {
        key,
        provider: spec.provider,
        model: spec.model,
        costTier: spec.costTier,
        kind: 'TEXT',
        pricingVersion: spec.pricingVersion,
        pricingUsdPerMillionTokens: spec.pricingUsdPerMillionTokens,
        limits: {
          timeoutMs: spec.timeoutMs,
          maxAttempts: spec.maxAttempts,
          maxInputUtf8Bytes: spec.maxInputUtf8Bytes,
          maxBillableInputTokens: spec.maxBillableInputTokens,
          maxOutputTokens: spec.maxOutputTokens,
        },
      } satisfies AiCentralModel,
    ] as const,
)

const embeddingModels = (
  Object.entries(AI_EMBEDDING_MODEL_REGISTRY) as [
    AiEmbeddingModelKey,
    (typeof AI_EMBEDDING_MODEL_REGISTRY)[AiEmbeddingModelKey],
  ][]
).map(
  ([key, spec]) =>
    [
      key,
      {
        key,
        provider: spec.provider,
        model: spec.model,
        costTier: spec.costTier,
        kind: 'EMBEDDING',
        pricingVersion: spec.pricingVersion,
        pricingUsdPerMillionTokens: { input: spec.inputUsdPerMillionTokens },
        limits: {
          timeoutMs: spec.timeoutMs,
          maxAttempts: spec.maxAttempts,
          maxInputUtf8Bytes: spec.maxInputUtf8Bytes,
          maxBillableInputTokens: spec.maxBillableInputTokens,
          dimensions: spec.dimensions,
        },
      } satisfies AiCentralModel,
    ] as const,
)

/** A read-only projection of the provider registries; it never creates a provider client. */
export const AI_CENTRAL_MODEL_REGISTRY = Object.freeze(
  Object.fromEntries([...textModels, ...embeddingModels]),
) as Readonly<Record<AiWorkloadId, AiCentralModel>>

const workloadIds = Object.keys(AI_CENTRAL_MODEL_REGISTRY) as [AiWorkloadId, ...AiWorkloadId[]]

export const AiConfigurationOverrideSchema = z
  .object({
    activation: z.enum(['DISABLED', 'ENABLED']).default('DISABLED'),
    scope: z.discriminatedUnion('level', [
      z.object({ level: z.literal('PLATFORM') }).strict(),
      z.object({ level: z.literal('WORKLOAD'), workloadId: z.enum(workloadIds) }).strict(),
      z
        .object({
          level: z.literal('CLIENT'),
          clientId: z.string().min(1).max(128),
          workloadId: z.enum(workloadIds),
        })
        .strict(),
      z
        .object({
          level: z.literal('VENUE'),
          clientId: z.string().min(1).max(128),
          venueId: z.string().min(1).max(128),
          workloadId: z.enum(workloadIds),
        })
        .strict(),
    ]),
    values: z
      .object({
        primaryModelKey: z.enum(workloadIds).optional(),
        fallback: z
          .object({
            enabled: z.boolean(),
            modelKeys: z.array(z.enum(workloadIds)).max(3),
          })
          .strict()
          .optional(),
        timeoutMs: z.number().int().min(100).max(120_000).optional(),
        maxAttempts: z.number().int().min(1).max(5).optional(),
        maxOutputTokens: z.number().int().min(1).max(32_000).nullable().optional(),
        /** 1e-8 USD units. This is a configured ceiling, not pricing or an invoice. */
        requestBudgetCeilingE8Usd: z.string().regex(/^\d+$/u).nullable().optional(),
        /** Provider processing tier, independent of the model key. */
        serviceTier: z.enum(['standard', 'fast']).optional(),
        /** Reasoning effort, independent of the model key. */
        reasoningEffort: z.enum(['none', 'low', 'medium', 'high']).optional(),
      })
      .strict(),
    /** Required for spend-expanding, fallback-enabling, or model-selection changes. */
    unsafeChangesEnabled: z.boolean().default(false),
    reason: z.string().trim().min(1).max(500),
  })
  .strict()

export type AiConfigurationOverride = z.infer<typeof AiConfigurationOverrideSchema>
export type AiConfigurationSourceLevel = 'PLATFORM' | 'WORKLOAD' | 'CLIENT' | 'VENUE'

export type AiEffectiveWorkloadConfiguration = {
  configurationVersion: typeof AI_CONFIGURATION_VERSION
  workloadId: AiWorkloadId
  kind: AiModelKind
  primaryModelKey: AiWorkloadId
  fallback: { enabled: boolean; modelKeys: AiWorkloadId[] }
  timeoutMs: number
  maxAttempts: number
  maxOutputTokens: number | null
  requestBudgetCeilingE8Usd: string | null
  /** Tier and effort the primary model runs with. Null for models without runtime options. */
  serviceTier: GuestServiceTier | null
  reasoningEffort: GuestReasoningEffort | null
  model: AiCentralModel
  sources: Record<
    | 'primaryModelKey'
    | 'fallback'
    | 'timeoutMs'
    | 'maxAttempts'
    | 'maxOutputTokens'
    | 'requestBudgetCeilingE8Usd'
    | 'serviceTier'
    | 'reasoningEffort',
    AiConfigurationSourceLevel
  >
}

/**
 * Runtime options to pass to the gateway: only fields that differ from the model key's built-in
 * values, so configurations with no tier/effort overrides send exactly what they sent before.
 */
export function guestRuntimeOptionsFor(
  effective: Pick<
    AiEffectiveWorkloadConfiguration,
    'primaryModelKey' | 'serviceTier' | 'reasoningEffort'
  >,
): { serviceTier?: GuestServiceTier; reasoningEffort?: GuestReasoningEffort } | undefined {
  if (!guestModelFamilyForKey(effective.primaryModelKey)) return undefined
  const builtIn = builtInGuestRuntime(effective.primaryModelKey)
  const options: { serviceTier?: GuestServiceTier; reasoningEffort?: GuestReasoningEffort } = {}
  if (effective.serviceTier !== null && effective.serviceTier !== builtIn.serviceTier)
    options.serviceTier = effective.serviceTier
  if (effective.reasoningEffort !== null && effective.reasoningEffort !== builtIn.reasoningEffort)
    options.reasoningEffort = effective.reasoningEffort
  return Object.keys(options).length > 0 ? options : undefined
}

function runtimeDefaults(modelKey: string): {
  serviceTier: GuestServiceTier | null
  reasoningEffort: GuestReasoningEffort | null
} {
  if (!guestModelFamilyForKey(modelKey)) return { serviceTier: null, reasoningEffort: null }
  return builtInGuestRuntime(modelKey)
}

const EFFORT_RANK: Record<GuestReasoningEffort, number> = { none: 0, low: 1, medium: 2, high: 3 }

function assertScopeMatches(
  override: AiConfigurationOverride,
  workloadId: AiWorkloadId,
  clientId?: string,
  venueId?: string,
): void {
  const scope = override.scope
  if ('workloadId' in scope && scope.workloadId !== workloadId)
    throw new Error(`AI ${scope.level.toLowerCase()} override targets another workload`)
  if ('clientId' in scope && scope.clientId !== clientId)
    throw new Error(`AI ${scope.level.toLowerCase()} override targets another client`)
  if ('venueId' in scope && scope.venueId !== venueId)
    throw new Error('AI venue override targets another venue')
}

function budgetIncreases(current: string | null, next: string | null): boolean {
  if (current === null) return false
  if (next === null) return true
  return BigInt(next) > BigInt(current)
}

export function resolveAiWorkloadConfiguration(params: {
  workloadId: AiWorkloadId
  defaultPrimaryModelKey?: AiWorkloadId
  clientId?: string
  venueId?: string
  overrides?: unknown[]
}): AiEffectiveWorkloadConfiguration {
  if (params.venueId && !params.clientId)
    throw new Error('AI venue resolution requires its owning client identity')

  const base = AI_CENTRAL_MODEL_REGISTRY[params.workloadId]
  if (!base) throw new Error('Unknown AI workload')
  const defaultPrimaryModelKey = params.defaultPrimaryModelKey ?? params.workloadId
  const defaultModel = AI_CENTRAL_MODEL_REGISTRY[defaultPrimaryModelKey]
  if (!defaultModel || defaultModel.kind !== base.kind) {
    throw new Error('AI workload default model is incompatible')
  }

  const effective: AiEffectiveWorkloadConfiguration = {
    configurationVersion: AI_CONFIGURATION_VERSION,
    workloadId: params.workloadId,
    kind: base.kind,
    primaryModelKey: defaultPrimaryModelKey,
    fallback: { enabled: false, modelKeys: [] },
    timeoutMs: defaultModel.limits.timeoutMs,
    maxAttempts: defaultModel.limits.maxAttempts,
    maxOutputTokens: defaultModel.limits.maxOutputTokens ?? null,
    requestBudgetCeilingE8Usd: null,
    ...runtimeDefaults(defaultPrimaryModelKey),
    model: defaultModel,
    sources: {
      primaryModelKey: 'PLATFORM',
      fallback: 'PLATFORM',
      timeoutMs: 'PLATFORM',
      maxAttempts: 'PLATFORM',
      maxOutputTokens: 'PLATFORM',
      requestBudgetCeilingE8Usd: 'PLATFORM',
      serviceTier: 'PLATFORM',
      reasoningEffort: 'PLATFORM',
    },
  }

  const rank: Record<AiConfigurationSourceLevel, number> = {
    PLATFORM: 0,
    WORKLOAD: 1,
    CLIENT: 2,
    VENUE: 3,
  }
  const parsed = (params.overrides ?? []).map((value) => AiConfigurationOverrideSchema.parse(value))
  parsed.sort((left, right) => rank[left.scope.level] - rank[right.scope.level])
  // Defaults belong to the selected model. Explicit policy limits still inherit field by field,
  // including PLATFORM limits, whose source label alone cannot distinguish them from defaults.
  const explicitlySetLimits = new Set<
    'timeoutMs' | 'maxAttempts' | 'maxOutputTokens' | 'serviceTier' | 'reasoningEffort'
  >()

  for (const override of parsed) {
    assertScopeMatches(override, params.workloadId, params.clientId, params.venueId)
    if (override.activation === 'DISABLED') continue
    const next = override.values
    const selected = next.primaryModelKey
      ? AI_CENTRAL_MODEL_REGISTRY[next.primaryModelKey]
      : effective.model
    if (selected.kind !== effective.kind)
      throw new Error('AI override cannot change the workload model kind')
    if (
      next.fallback?.modelKeys.some((key) => AI_CENTRAL_MODEL_REGISTRY[key].kind !== effective.kind)
    )
      throw new Error('AI fallback cannot cross workload model kinds')

    const unsafe =
      (next.primaryModelKey !== undefined && next.primaryModelKey !== effective.primaryModelKey) ||
      next.fallback?.enabled === true ||
      (next.maxAttempts !== undefined && next.maxAttempts > effective.maxAttempts) ||
      (next.maxOutputTokens !== undefined &&
        next.maxOutputTokens !== null &&
        (effective.maxOutputTokens === null || next.maxOutputTokens > effective.maxOutputTokens)) ||
      (next.requestBudgetCeilingE8Usd !== undefined &&
        budgetIncreases(effective.requestBudgetCeilingE8Usd, next.requestBudgetCeilingE8Usd)) ||
      (next.serviceTier === 'fast' && effective.serviceTier !== 'fast') ||
      (next.reasoningEffort !== undefined &&
        (effective.reasoningEffort === null ||
          EFFORT_RANK[next.reasoningEffort] > EFFORT_RANK[effective.reasoningEffort]))
    if (unsafe && !override.unsafeChangesEnabled)
      throw new Error('AI override contains a default-off unsafe change')

    const level = override.scope.level
    if (next.primaryModelKey !== undefined) {
      effective.primaryModelKey = next.primaryModelKey
      effective.model = selected
      effective.sources.primaryModelKey = level
      if (!explicitlySetLimits.has('timeoutMs')) {
        effective.timeoutMs = selected.limits.timeoutMs
        effective.sources.timeoutMs = level
      }
      if (!explicitlySetLimits.has('maxAttempts')) {
        effective.maxAttempts = selected.limits.maxAttempts
        effective.sources.maxAttempts = level
      }
      if (!explicitlySetLimits.has('maxOutputTokens')) {
        effective.maxOutputTokens = selected.limits.maxOutputTokens ?? null
        effective.sources.maxOutputTokens = level
      }
      const modelRuntime = runtimeDefaults(next.primaryModelKey)
      if (!explicitlySetLimits.has('serviceTier')) {
        effective.serviceTier = modelRuntime.serviceTier
        effective.sources.serviceTier = level
      }
      if (!explicitlySetLimits.has('reasoningEffort')) {
        effective.reasoningEffort = modelRuntime.reasoningEffort
        effective.sources.reasoningEffort = level
      }
    }
    if (next.fallback !== undefined) {
      effective.fallback = { ...next.fallback, modelKeys: [...next.fallback.modelKeys] }
      effective.sources.fallback = level
    }
    if (next.timeoutMs !== undefined) {
      effective.timeoutMs = next.timeoutMs
      effective.sources.timeoutMs = level
      explicitlySetLimits.add('timeoutMs')
    }
    if (next.maxAttempts !== undefined) {
      effective.maxAttempts = next.maxAttempts
      effective.sources.maxAttempts = level
      explicitlySetLimits.add('maxAttempts')
    }
    if (next.maxOutputTokens !== undefined) {
      effective.maxOutputTokens = next.maxOutputTokens
      effective.sources.maxOutputTokens = level
      explicitlySetLimits.add('maxOutputTokens')
    }
    if (next.requestBudgetCeilingE8Usd !== undefined) {
      effective.requestBudgetCeilingE8Usd = next.requestBudgetCeilingE8Usd
      effective.sources.requestBudgetCeilingE8Usd = level
    }
    if (next.serviceTier !== undefined) {
      effective.serviceTier = next.serviceTier
      effective.sources.serviceTier = level
      explicitlySetLimits.add('serviceTier')
    }
    if (next.reasoningEffort !== undefined) {
      effective.reasoningEffort = next.reasoningEffort
      effective.sources.reasoningEffort = level
      explicitlySetLimits.add('reasoningEffort')
    }
  }

  // An inherited tier/effort the final model cannot run (for example a client-wide "none" with a
  // venue on Terra) falls back to that model's own value instead of failing visitor chat.
  // Writes are validated against the full effective result, so this only covers later changes.
  const family = guestModelFamilyForKey(effective.primaryModelKey)
  if (family) {
    const own = builtInGuestRuntime(effective.primaryModelKey)
    if (effective.serviceTier === null || !family.serviceTiers.includes(effective.serviceTier)) {
      effective.serviceTier = own.serviceTier
      effective.sources.serviceTier = effective.sources.primaryModelKey
    }
    if (
      effective.reasoningEffort !== null &&
      !family.reasoningEfforts.includes(effective.reasoningEffort)
    ) {
      effective.reasoningEffort = own.reasoningEffort
      effective.sources.reasoningEffort = effective.sources.primaryModelKey
    }
  } else {
    effective.serviceTier = null
    effective.reasoningEffort = null
  }

  return effective
}

/**
 * A short, stable fingerprint of what a workload resolves to (values and their sources). The
 * operator sees the same fingerprint in guide settings and on each answer, so "did the answer use
 * these settings?" is a direct comparison.
 */
export function aiWorkloadConfigurationFingerprint(
  effective: Pick<
    AiEffectiveWorkloadConfiguration,
    | 'primaryModelKey'
    | 'fallback'
    | 'timeoutMs'
    | 'maxAttempts'
    | 'maxOutputTokens'
    | 'requestBudgetCeilingE8Usd'
    | 'serviceTier'
    | 'reasoningEffort'
  >,
): string {
  const canonical = JSON.stringify([
    effective.primaryModelKey,
    effective.fallback.enabled,
    effective.fallback.modelKeys,
    effective.timeoutMs,
    effective.maxAttempts,
    effective.maxOutputTokens,
    effective.requestBudgetCeilingE8Usd,
    effective.serviceTier,
    effective.reasoningEffort,
  ])
  return `cfg_${createHash('sha256').update(canonical).digest('hex').slice(0, 16)}`
}
