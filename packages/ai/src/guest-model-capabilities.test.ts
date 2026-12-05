import { describe, expect, it } from 'vitest'

import {
  applyGuestRuntimeOptions,
  assertGuestRuntimeOptions,
  builtInGuestRuntime,
  GuestRuntimeOptionError,
} from './guest-model-capabilities'
import { getAiModelSpec } from './model-registry'
import { guestRuntimeOptionsFor, resolveAiWorkloadConfiguration } from './workload-configuration'

const venueScope = {
  level: 'VENUE' as const,
  clientId: 'tenant-a',
  venueId: 'venue-a',
  workloadId: 'guest-chat' as const,
}
const clientScope = {
  level: 'CLIENT' as const,
  clientId: 'tenant-a',
  workloadId: 'guest-chat' as const,
}

function resolve(overrides: unknown[]) {
  return resolveAiWorkloadConfiguration({
    workloadId: 'guest-chat',
    defaultPrimaryModelKey: 'guest-chat-luna',
    clientId: 'tenant-a',
    venueId: 'venue-a',
    overrides,
  })
}

describe('guest model capabilities', () => {
  it('reports the built-in tier and effort of each visitor model key', () => {
    expect(builtInGuestRuntime('guest-chat-luna')).toEqual({
      serviceTier: 'fast',
      reasoningEffort: 'high',
    })
    expect(builtInGuestRuntime('guest-chat-sol')).toEqual({
      serviceTier: 'standard',
      reasoningEffort: null,
    })
    expect(builtInGuestRuntime('guest-chat-terra-fast')).toEqual({
      serviceTier: 'fast',
      reasoningEffort: 'low',
    })
  })

  it('refuses unsupported combinations and names the allowed values', () => {
    expect(() =>
      assertGuestRuntimeOptions('guest-chat-terra-fast', { reasoningEffort: 'none' }),
    ).toThrow(/Terra does not support none reasoning; choose low, medium, high/u)
    expect(() => assertGuestRuntimeOptions('guest-chat', { serviceTier: 'fast' })).toThrow(
      GuestRuntimeOptionError,
    )
    expect(() =>
      assertGuestRuntimeOptions('guest-chat-luna', {
        serviceTier: 'standard',
        reasoningEffort: 'none',
      }),
    ).not.toThrow()
  })

  it('reprices a spec when the tier changes so budgets follow the real rate', () => {
    const standard = applyGuestRuntimeOptions(getAiModelSpec('guest-chat-luna'), {
      serviceTier: 'standard',
    })
    expect(standard.serviceTier).toBeUndefined()
    expect(standard.pricingUsdPerMillionTokens).toEqual({
      input: 0.1,
      output: 0.5,
      cacheWrite: 0.125,
      cacheRead: 0.01,
    })
    const fastSol = applyGuestRuntimeOptions(getAiModelSpec('guest-chat-sol'), {
      serviceTier: 'fast',
      reasoningEffort: 'medium',
    })
    expect(fastSol).toMatchObject({
      serviceTier: 'fast',
      reasoningEffort: 'medium',
      model: 'gpt-6.1-sol',
    })
    expect(fastSol.pricingUsdPerMillionTokens.input).toBe(4)
  })

  it('leaves a spec untouched when no option is requested', () => {
    const spec = getAiModelSpec('guest-chat-luna')
    expect(applyGuestRuntimeOptions(spec, undefined)).toBe(spec)
    expect(applyGuestRuntimeOptions(spec, {})).toBe(spec)
  })
})

describe('tier and effort resolution', () => {
  it('existing venues resolve to the model key values and send no runtime options', () => {
    const effective = resolve([])
    expect(effective).toMatchObject({ serviceTier: 'fast', reasoningEffort: 'high' })
    expect(effective.sources.serviceTier).toBe('PLATFORM')
    expect(guestRuntimeOptionsFor(effective)).toBeUndefined()
  })

  it('a venue can turn Fast off without changing model, and the source says venue', () => {
    const effective = resolve([
      {
        activation: 'ENABLED',
        scope: venueScope,
        values: { serviceTier: 'standard' },
        reason: 'test',
      },
    ])
    expect(effective).toMatchObject({ primaryModelKey: 'guest-chat-luna', serviceTier: 'standard' })
    expect(effective.sources.serviceTier).toBe('VENUE')
    expect(guestRuntimeOptionsFor(effective)).toEqual({ serviceTier: 'standard' })
  })

  it('turning Fast on or raising effort is a spend-expanding change', () => {
    expect(() =>
      resolve([
        {
          activation: 'ENABLED',
          scope: venueScope,
          values: { primaryModelKey: 'guest-chat-sol', serviceTier: 'fast' },
          unsafeChangesEnabled: false,
          reason: 'test',
        },
      ]),
    ).toThrow(/unsafe/u)
  })

  it('switching model resets inherited tier/effort to the new model unless set explicitly', () => {
    const effective = resolve([
      {
        activation: 'ENABLED',
        scope: clientScope,
        values: { reasoningEffort: 'none' },
        unsafeChangesEnabled: true,
        reason: 'test',
      },
      {
        activation: 'ENABLED',
        scope: venueScope,
        values: { primaryModelKey: 'guest-chat-terra-fast' },
        unsafeChangesEnabled: true,
        reason: 'test',
      },
    ])
    expect(effective).toMatchObject({
      primaryModelKey: 'guest-chat-terra-fast',
      serviceTier: 'fast',
      reasoningEffort: 'low',
    })
    expect(effective.sources.reasoningEffort).toBe('VENUE')
  })

  it('an inherited effort the final model cannot run falls back instead of failing chat', () => {
    const effective = resolve([
      {
        activation: 'ENABLED',
        scope: clientScope,
        values: { primaryModelKey: 'guest-chat-terra-fast' },
        unsafeChangesEnabled: true,
        reason: 'test',
      },
      {
        activation: 'ENABLED',
        scope: venueScope,
        values: { reasoningEffort: 'none' },
        reason: 'test',
      },
    ])
    expect(effective.reasoningEffort).toBe('low')
    expect(effective.sources.reasoningEffort).toBe('CLIENT')
  })

  it('non-visitor models carry no tier or effort', () => {
    const effective = resolveAiWorkloadConfiguration({ workloadId: 'weekly-report' })
    expect(effective).toMatchObject({ serviceTier: null, reasoningEffort: null })
    expect(guestRuntimeOptionsFor(effective)).toBeUndefined()
  })
})
