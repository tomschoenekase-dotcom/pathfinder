/**
 * Plain values and checks the visitor chat bundle needs at runtime. This module must not
 * import zod: the zod-backed contracts stay on the server, and these mirror them exactly
 * (guest-client.test.ts holds each one to its schema).
 */
import type { ChatAppearance } from './chat-appearance'
import type { GuestResponseBlock, GuestResponsePlace } from './guest-response'
import type { GuestVisitContextInput } from './guest-visit-context'

export const GUEST_PUBLIC_ERROR_CODES = [
  'PROVIDER_UNAVAILABLE',
  'RATE_LIMITED',
  'OUTCOME_AMBIGUOUS',
  'CONTENT_UNAVAILABLE',
  'REJECTED',
  'TRANSIENT_FAILURE',
] as const

export type GuestPublicErrorCodeValue = (typeof GUEST_PUBLIC_ERROR_CODES)[number]

export function isGuestPublicErrorCode(value: unknown): value is GuestPublicErrorCodeValue {
  return (
    typeof value === 'string' && (GUEST_PUBLIC_ERROR_CODES as readonly string[]).includes(value)
  )
}

export const DEFAULT_CHAT_APPEARANCE: ChatAppearance = Object.freeze({
  version: 1,
  userBubble: true,
  assistantBubble: false,
  userTextColor: null,
  assistantTextColor: null,
  userBubbleColor: null,
  assistantSurfaceColor: null,
  title: null,
  headerTitleColor: null,
  headerColor: null,
  footerColor: null,
  background: Object.freeze({ mode: 'none', focalX: 50, focalY: 50, dim: 45 }),
  requestMore: true,
  actionLinks: false,
  actionButtons: false,
}) as ChatAppearance

/** Fixed input limits for a single bounded guest visit context payload. */
export const GUEST_VISIT_CONTEXT_LIMITS = {
  visitedPlaceIds: 20,
  placeIdLength: 191,
  interests: 5,
  interestLength: 80,
  remainingMinutes: 600,
} as const

export const GUEST_PLACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u

const VISIT_CONTEXT_KEYS = new Set(['visitedPlaceIds', 'interests', 'remainingMinutes'])

function trimmedStrings(value: unknown, maxItems: number, maxLength: number): string[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > maxItems) return null
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    const trimmed = item.trim()
    if (trimmed.length < 1 || trimmed.length > maxLength) return null
    result.push(trimmed)
  }
  return result
}

/** Same result as GuestVisitContextInput.safeParse, without zod. */
export function parseGuestVisitContext(
  input: unknown,
): { success: true; data: GuestVisitContextInput } | { success: false } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { success: false }
  const record = input as Record<string, unknown>
  if (Object.keys(record).some((key) => !VISIT_CONTEXT_KEYS.has(key))) return { success: false }

  const limits = GUEST_VISIT_CONTEXT_LIMITS
  const visitedPlaceIds = trimmedStrings(
    record.visitedPlaceIds,
    limits.visitedPlaceIds,
    limits.placeIdLength,
  )
  if (
    !visitedPlaceIds ||
    visitedPlaceIds.some((id) => !GUEST_PLACE_ID_PATTERN.test(id)) ||
    new Set(visitedPlaceIds).size !== visitedPlaceIds.length
  ) {
    return { success: false }
  }
  const interests = trimmedStrings(record.interests, limits.interests, limits.interestLength)
  if (!interests) return { success: false }

  const minutes = record.remainingMinutes
  if (
    minutes !== undefined &&
    minutes !== null &&
    (typeof minutes !== 'number' ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > limits.remainingMinutes)
  ) {
    return { success: false }
  }

  return {
    success: true,
    data: {
      visitedPlaceIds,
      interests,
      ...('remainingMinutes' in record ? { remainingMinutes: minutes as number | null } : {}),
    },
  }
}

export function legacyGuestResponseToBlocks(input: {
  content: string
  places?: GuestResponsePlace[]
}): GuestResponseBlock[] {
  return [
    ...(input.content.trim() ? [{ type: 'text' as const, text: input.content }] : []),
    ...(input.places?.length ? [{ type: 'places' as const, places: input.places }] : []),
  ]
}
