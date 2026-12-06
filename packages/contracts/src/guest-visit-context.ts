import { z } from 'zod'

import { GUEST_PLACE_ID_PATTERN, GUEST_VISIT_CONTEXT_LIMITS } from './guest-client'

export { GUEST_VISIT_CONTEXT_LIMITS }

const placeId = z
  .string()
  .trim()
  .min(1)
  .max(GUEST_VISIT_CONTEXT_LIMITS.placeIdLength)
  .regex(GUEST_PLACE_ID_PATTERN, 'Place IDs must use bounded identifier characters')

/**
 * Explicit visitor-provided context only. Persistence lifetime, reset behavior,
 * expiry, and public/private sharing policy belong to the consuming boundary.
 */
export const GuestVisitContextInput = z
  .object({
    visitedPlaceIds: z
      .array(placeId)
      .max(GUEST_VISIT_CONTEXT_LIMITS.visitedPlaceIds)
      .refine((ids) => new Set(ids).size === ids.length, 'Visited place IDs must be unique')
      .default([]),
    interests: z
      .array(z.string().trim().min(1).max(GUEST_VISIT_CONTEXT_LIMITS.interestLength))
      .max(GUEST_VISIT_CONTEXT_LIMITS.interests)
      .default([]),
    remainingMinutes: z
      .number()
      .int()
      .min(1)
      .max(GUEST_VISIT_CONTEXT_LIMITS.remainingMinutes)
      .nullable()
      .optional(),
  })
  .strict()

export type GuestVisitContextInput = z.infer<typeof GuestVisitContextInput>
