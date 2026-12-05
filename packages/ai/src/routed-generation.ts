import {
  assertLocalLunaPlannerProfile,
  type LocalLunaPlannerProfile,
} from './local-luna-planner-profile'
import {
  AiGatewayError,
  generateText,
  type AiMessage,
  type AiSystemBlock,
  type AiTextResult,
  type AiUsageSink,
} from './anthropic'
import type { AiAdmissionGuard } from './admission'
import { withAiRequestBudgetCeiling, type AiBudgetGate } from './budget'
import type { AiModelKey } from './model-registry'
import type { GuestRuntimeOptions } from './guest-model-capabilities'
import { AI_MODEL_REGISTRY, getLocalLunaPlannerModelSpec } from './model-registry'
import type { AiRouteCandidate, AiRoutePlan } from './capability-routing'

export type RoutedAiTextResult<TParsed = string> = AiTextResult<TParsed> & {
  route: {
    capability: AiRoutePlan['capability']
    workloadId: AiRoutePlan['workloadId']
    modelKey: AiModelKey
    fallbackUsed: boolean
  }
}

function textModelKey(candidate: AiRouteCandidate): AiModelKey {
  // Validate each candidate immediately before it can reach admission, budget,
  // or provider dispatch. A stale fallback must fail closed after an earlier
  // candidate fails rather than silently substituting the registry's model.
  if (!(candidate.modelKey in AI_MODEL_REGISTRY)) {
    throw new Error(`No text provider adapter is registered for ${candidate.modelKey}`)
  }
  const modelKey = candidate.modelKey as AiModelKey
  if (AI_MODEL_REGISTRY[modelKey].provider !== candidate.provider) {
    throw new Error(`Text provider identity mismatch for ${candidate.modelKey}`)
  }
  if (AI_MODEL_REGISTRY[modelKey].model !== candidate.model) {
    throw new Error(`Text model identity mismatch for ${candidate.modelKey}`)
  }
  return modelKey
}

/** Executes an already-authorized route plan and records route metadata on every attempt. */
export async function generateTextForCapability<TParsed = string>(params: {
  invocationProfile?: LocalLunaPlannerProfile
  route: AiRoutePlan
  /** Operator-selected tier/effort for the primary candidate only; fallbacks keep their own. */
  runtimeOptions?: GuestRuntimeOptions
  system: AiSystemBlock[]
  messages: AiMessage[]
  maxOutputTokens?: number
  timeoutMs?: number
  maxAttempts?: number
  retryDelayMs?: number
  usageSink: AiUsageSink
  admissionGuard: AiAdmissionGuard
  budgetGate: AiBudgetGate
  requestBudgetCeilingE8Usd?: string | null
  parseResponse?: (text: string) => TParsed
  invocationId?: string
  onBeforeFirstDispatch?: () => Promise<void>
  onTextDelta?: (delta: string) => void | Promise<void>
  signal?: AbortSignal
}): Promise<RoutedAiTextResult<TParsed>> {
  const profile = params.invocationProfile
  const candidates =
    profile !== undefined ? structuredClone(params.route.candidates) : params.route.candidates
  if (profile !== undefined) {
    if (candidates.length !== 1 || candidates[0]!.fallback)
      throw new Error('Local planner profile requires one primary route candidate')
    const registeredSpec = AI_MODEL_REGISTRY[textModelKey(candidates[0]!)]
    const spec =
      registeredSpec.provider === 'openai' && registeredSpec.model === 'gpt-6-luna'
        ? getLocalLunaPlannerModelSpec()
        : registeredSpec
    assertLocalLunaPlannerProfile(profile, spec, {
      maxAttempts: params.maxAttempts ?? spec.maxAttempts,
      maxOutputTokens: params.maxOutputTokens ?? spec.maxOutputTokens,
      streaming: Boolean(params.onTextDelta),
      explicitCache: params.system.some((block) => block.cache_control?.type === 'ephemeral'),
    })
  }
  const budgetGate =
    params.requestBudgetCeilingE8Usd === undefined || params.requestBudgetCeilingE8Usd === null
      ? params.budgetGate
      : withAiRequestBudgetCeiling(params.budgetGate, BigInt(params.requestBudgetCeilingE8Usd))
  let lastError: unknown
  let dispatchFencePassed = false
  let budgetAttemptNumberOffset = 0
  for (const candidate of candidates) {
    const modelKey = textModelKey(candidate)
    try {
      const result = await generateText({
        modelKey,
        ...(profile ? { invocationProfile: profile } : {}),
        ...(params.runtimeOptions && !candidate.fallback && !profile
          ? { runtimeOptions: params.runtimeOptions }
          : {}),
        system: params.system,
        messages: params.messages,
        usageSink: async (usage) =>
          params.usageSink({
            ...usage,
            capability: params.route.capability,
            requestType: params.route.workloadId,
            routeModelKey: modelKey,
            fallbackUsed: candidate.fallback,
          }),
        admissionGuard: params.admissionGuard,
        budgetGate,
        ...(params.maxOutputTokens !== undefined
          ? { maxOutputTokens: params.maxOutputTokens }
          : {}),
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
        ...(params.maxAttempts !== undefined ? { maxAttempts: params.maxAttempts } : {}),
        ...(params.retryDelayMs !== undefined ? { retryDelayMs: params.retryDelayMs } : {}),
        ...(params.parseResponse ? { parseResponse: params.parseResponse } : {}),
        ...(params.invocationId ? { invocationId: params.invocationId } : {}),
        budgetAttemptNumberOffset,
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.onTextDelta ? { onTextDelta: params.onTextDelta } : {}),
        ...(params.onBeforeFirstDispatch
          ? {
              onBeforeFirstDispatch: async () => {
                if (dispatchFencePassed) return
                await params.onBeforeFirstDispatch?.()
                dispatchFencePassed = true
              },
            }
          : {}),
      })
      return {
        ...result,
        route: {
          capability: params.route.capability,
          workloadId: params.route.workloadId,
          modelKey,
          fallbackUsed: candidate.fallback,
        },
      }
    } catch (error) {
      lastError = error
      if (params.signal?.aborted) throw error
      // Route fallbacks are for provider/model failures. Admission, budget,
      // policy, accounting, and dispatch-fence failures must fail closed so a
      // second candidate cannot bypass the rejected control.
      if (
        !(error instanceof AiGatewayError) ||
        error.textEmitted ||
        error.code === 'provider-incomplete-response'
      )
        throw error
      budgetAttemptNumberOffset += error.attempts
    }
  }
  throw lastError ?? new Error('AI route plan contained no text candidates')
}
