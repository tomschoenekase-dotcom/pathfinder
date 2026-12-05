import { AI_MODEL_REGISTRY, type AiModelKey, type AiModelSpec } from './model-registry'

/**
 * What each visitor-chat model accepts, so an operator can change processing tier and reasoning
 * independently of the model key and invalid combinations are refused before anything is saved.
 *
 * Only values already exercised against the provider are listed. Adding a value here is an
 * engineering change, not an operator setting.
 */
export type GuestServiceTier = 'standard' | 'fast'
export type GuestReasoningEffort = 'none' | 'low' | 'medium' | 'high'

export type GuestModelFamily = 'luna' | 'terra' | 'sol'

export type GuestModelCapability = Readonly<{
  family: GuestModelFamily
  label: string
  provider: 'openai'
  model: string
  serviceTiers: readonly GuestServiceTier[]
  reasoningEfforts: readonly GuestReasoningEffort[]
  /** Accepts a visitor photo alongside text. Enforced again by the photo path. */
  imageInput: boolean
  /** Standard-tier list prices; Fast is billed at `fastPriceMultiplier` times these. */
  standardPricingUsdPerMillionTokens: AiModelSpec['pricingUsdPerMillionTokens']
  standardPricingVersion: string
  fastPricingVersion: string
  fastPriceMultiplier: 2
}>

const FAST_PRICING_VERSION = 'openai-fast-public-2026-10-26'

export const GUEST_MODEL_FAMILIES: Readonly<Record<GuestModelFamily, GuestModelCapability>> = {
  luna: {
    family: 'luna',
    label: 'Luna',
    provider: 'openai',
    model: 'gpt-6-luna',
    serviceTiers: ['standard', 'fast'],
    reasoningEfforts: ['none', 'low', 'medium', 'high'],
    imageInput: true,
    standardPricingUsdPerMillionTokens: {
      input: 0.1,
      output: 0.5,
      cacheWrite: 0.125,
      cacheRead: 0.01,
    },
    standardPricingVersion: 'openai-standard-public-2026-09-22',
    fastPricingVersion: FAST_PRICING_VERSION,
    fastPriceMultiplier: 2,
  },
  terra: {
    family: 'terra',
    label: 'Terra',
    provider: 'openai',
    model: 'gpt-6.1-terra',
    serviceTiers: ['standard', 'fast'],
    // Terra rejects "minimal"; "none" has not been exercised.
    reasoningEfforts: ['low', 'medium', 'high'],
    imageInput: true,
    standardPricingUsdPerMillionTokens: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.05 },
    standardPricingVersion: 'openai-standard-public-2026-10-26',
    fastPricingVersion: FAST_PRICING_VERSION,
    fastPriceMultiplier: 2,
  },
  sol: {
    family: 'sol',
    label: 'Sol',
    provider: 'openai',
    model: 'gpt-6.1-sol',
    serviceTiers: ['standard', 'fast'],
    reasoningEfforts: ['low', 'medium', 'high'],
    imageInput: true,
    standardPricingUsdPerMillionTokens: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
    standardPricingVersion: 'openai-standard-public-2026-10-22',
    fastPricingVersion: FAST_PRICING_VERSION,
    fastPriceMultiplier: 2,
  },
}

export function guestModelFamilyForSpec(spec: Pick<AiModelSpec, 'provider' | 'model'>) {
  if (spec.provider !== 'openai') return null
  return (Object.values(GUEST_MODEL_FAMILIES).find((family) => family.model === spec.model) ??
    null) as GuestModelCapability | null
}

export function guestModelFamilyForKey(modelKey: string): GuestModelCapability | null {
  const spec = (AI_MODEL_REGISTRY as Record<string, AiModelSpec | undefined>)[modelKey]
  return spec ? guestModelFamilyForSpec(spec) : null
}

/** The tier and effort a model key runs with when nothing overrides them. */
export function builtInGuestRuntime(modelKey: string): {
  serviceTier: GuestServiceTier
  reasoningEffort: GuestReasoningEffort | null
} {
  const spec = (AI_MODEL_REGISTRY as Record<string, AiModelSpec | undefined>)[modelKey]
  const effort = spec?.reasoningEffort
  return {
    serviceTier: spec?.serviceTier === 'fast' ? 'fast' : 'standard',
    reasoningEffort:
      effort === 'none' || effort === 'low' || effort === 'medium' || effort === 'high'
        ? effort
        : null,
  }
}

export type GuestRuntimeOptions = Readonly<{
  serviceTier?: GuestServiceTier
  reasoningEffort?: GuestReasoningEffort
}>

export class GuestRuntimeOptionError extends Error {
  readonly code = 'UNSUPPORTED_COMBINATION'
  constructor(
    message: string,
    readonly allowed: Readonly<{
      serviceTiers: readonly GuestServiceTier[]
      reasoningEfforts: readonly GuestReasoningEffort[]
    }>,
  ) {
    super(message)
  }
}

/** Throws a plain-language error naming the allowed values when a combination is unsupported. */
export function assertGuestRuntimeOptions(modelKey: string, options: GuestRuntimeOptions): void {
  if (options.serviceTier === undefined && options.reasoningEffort === undefined) return
  const family = guestModelFamilyForKey(modelKey)
  if (!family) {
    throw new GuestRuntimeOptionError(`${modelKey} does not support changing Fast or reasoning`, {
      serviceTiers: [],
      reasoningEfforts: [],
    })
  }
  const allowed = { serviceTiers: family.serviceTiers, reasoningEfforts: family.reasoningEfforts }
  if (options.serviceTier !== undefined && !family.serviceTiers.includes(options.serviceTier))
    throw new GuestRuntimeOptionError(
      `${family.label} does not support the ${options.serviceTier} tier; choose ${family.serviceTiers.join(' or ')}`,
      allowed,
    )
  if (
    options.reasoningEffort !== undefined &&
    !family.reasoningEfforts.includes(options.reasoningEffort)
  )
    throw new GuestRuntimeOptionError(
      `${family.label} does not support ${options.reasoningEffort} reasoning; choose ${family.reasoningEfforts.join(', ')}`,
      allowed,
    )
}

/**
 * Applies operator-selected tier and effort to a registered spec. Pricing follows the tier so
 * budget reservations and cost estimates stay correct. Unknown models are returned unchanged
 * only when no option is requested.
 */
export function applyGuestRuntimeOptions(
  spec: AiModelSpec,
  options: GuestRuntimeOptions | undefined,
): AiModelSpec {
  if (!options || (options.serviceTier === undefined && options.reasoningEffort === undefined))
    return spec
  const family = guestModelFamilyForSpec(spec)
  if (!family)
    throw new GuestRuntimeOptionError('Model does not support runtime options', {
      serviceTiers: [],
      reasoningEfforts: [],
    })
  const tier = options.serviceTier ?? (spec.serviceTier === 'fast' ? 'fast' : 'standard')
  const effort = options.reasoningEffort ?? spec.reasoningEffort
  if (!family.serviceTiers.includes(tier))
    throw new GuestRuntimeOptionError(`${family.label} does not support ${tier}`, family)
  if (effort !== undefined && !(family.reasoningEfforts as readonly string[]).includes(effort))
    throw new GuestRuntimeOptionError(`${family.label} does not support ${effort}`, family)
  const base = family.standardPricingUsdPerMillionTokens
  const multiplier = tier === 'fast' ? family.fastPriceMultiplier : 1
  const rest: AiModelSpec = { ...spec }
  delete rest.serviceTier
  return {
    ...rest,
    ...(tier === 'fast' ? { serviceTier: 'fast' as const } : {}),
    ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    pricingVersion: tier === 'fast' ? family.fastPricingVersion : family.standardPricingVersion,
    pricingUsdPerMillionTokens: {
      input: base.input * multiplier,
      output: base.output * multiplier,
      cacheWrite: base.cacheWrite * multiplier,
      cacheRead: base.cacheRead * multiplier,
    },
  }
}

export function isGuestModelKey(value: string): value is AiModelKey {
  return guestModelFamilyForKey(value) !== null
}
