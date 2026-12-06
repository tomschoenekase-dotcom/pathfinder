import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { ChatAppearanceSchema } from './chat-appearance'
import {
  GUEST_PUBLIC_ERROR_CODES,
  GUEST_VISIT_CONTEXT_LIMITS,
  isGuestPublicErrorCode,
  parseGuestVisitContext,
  DEFAULT_CHAT_APPEARANCE,
} from './guest-client'
import { GuestPublicErrorCode } from './guest-response'
import { GuestVisitContextInput } from './guest-visit-context'

const long = (length: number) => 'a'.repeat(length)
const ids = (count: number) => Array.from({ length: count }, (_, index) => `place-${index}`)

const visitContextCases: unknown[] = [
  {},
  { visitedPlaceIds: [], interests: [] },
  { visitedPlaceIds: ['a1', ' b.2:c-d_e '], interests: [' art ', 'food'] },
  { visitedPlaceIds: ['a1', 'a1'] },
  { visitedPlaceIds: ['a1', ' a1 '] },
  { visitedPlaceIds: ['-leading'] },
  { visitedPlaceIds: ['has space'] },
  { visitedPlaceIds: ['   '] },
  { visitedPlaceIds: [long(GUEST_VISIT_CONTEXT_LIMITS.placeIdLength)] },
  { visitedPlaceIds: [long(GUEST_VISIT_CONTEXT_LIMITS.placeIdLength + 1)] },
  { visitedPlaceIds: ids(GUEST_VISIT_CONTEXT_LIMITS.visitedPlaceIds) },
  { visitedPlaceIds: ids(GUEST_VISIT_CONTEXT_LIMITS.visitedPlaceIds + 1) },
  { visitedPlaceIds: [1] },
  { visitedPlaceIds: 'a1' },
  { visitedPlaceIds: null },
  { interests: [long(GUEST_VISIT_CONTEXT_LIMITS.interestLength)] },
  { interests: [long(GUEST_VISIT_CONTEXT_LIMITS.interestLength + 1)] },
  { interests: ['a', 'b', 'c', 'd', 'e'] },
  { interests: ['a', 'b', 'c', 'd', 'e', 'f'] },
  { interests: ['dup', 'dup'] },
  { interests: [''] },
  { remainingMinutes: 1 },
  { remainingMinutes: GUEST_VISIT_CONTEXT_LIMITS.remainingMinutes },
  { remainingMinutes: GUEST_VISIT_CONTEXT_LIMITS.remainingMinutes + 1 },
  { remainingMinutes: 0 },
  { remainingMinutes: 1.5 },
  { remainingMinutes: Number.NaN },
  { remainingMinutes: Number.POSITIVE_INFINITY },
  { remainingMinutes: '30' },
  { remainingMinutes: null },
  { remainingMinutes: undefined },
  { extra: true },
  { visitedPlaceIds: [], interests: [], remainingMinutes: 30, extra: 1 },
  null,
  undefined,
  [],
  'context',
  42,
]

describe('guest-client mirrors the zod contracts', () => {
  it('parses every visit context exactly as GuestVisitContextInput does', () => {
    for (const input of visitContextCases) {
      const expected = GuestVisitContextInput.safeParse(input)
      const actual = parseGuestVisitContext(input)
      expect({ input, success: actual.success }).toEqual({ input, success: expected.success })
      if (expected.success && actual.success) expect(actual.data).toEqual(expected.data)
    }
  })

  it('accepts exactly the public error codes', () => {
    expect([...GUEST_PUBLIC_ERROR_CODES]).toEqual(GuestPublicErrorCode.options)
    for (const value of [...GUEST_PUBLIC_ERROR_CODES, 'OTHER', '', null, 3]) {
      expect(isGuestPublicErrorCode(value)).toBe(GuestPublicErrorCode.safeParse(value).success)
    }
  })

  it('keeps a default appearance the schema accepts', () => {
    expect(ChatAppearanceSchema.parse(DEFAULT_CHAT_APPEARANCE)).toEqual(DEFAULT_CHAT_APPEARANCE)
  })

  it('never imports zod at runtime', () => {
    const source = readFileSync(new URL('./guest-client.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from 'zod'/)
    expect(source.match(/^import (?!type ).*$/gmu) ?? []).toEqual([])
    const languages = readFileSync(new URL('./chat-languages.ts', import.meta.url), 'utf8')
    expect(languages).not.toMatch(/^import /mu)
  })
})
