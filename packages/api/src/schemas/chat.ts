import { GuestVisitContextInput } from '@pathfinder/contracts/guest-visit-context'
import {
  SUPPORTED_CHAT_LANGUAGE_LABELS,
  SUPPORTED_CHAT_LANGUAGES,
  type SupportedChatLanguage,
} from '@pathfinder/contracts/chat-languages'
import { z } from 'zod'

export { SUPPORTED_CHAT_LANGUAGES, type SupportedChatLanguage }

export const SupportedChatLanguageInput = z.enum(SUPPORTED_CHAT_LANGUAGE_LABELS)

export const VisitorEntrySurfaceInput = z.enum(['direct', 'qr', 'website', 'app'])
export type VisitorEntrySurfaceInput = z.infer<typeof VisitorEntrySurfaceInput>

const guestCoordinatesShape = {
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
} as const

function validateGuestCoordinates(
  value: { lat?: number | undefined; lng?: number | undefined },
  ctx: z.RefinementCtx,
): void {
  const hasLat = value.lat !== undefined
  const hasLng = value.lng !== undefined

  if (hasLat !== hasLng) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Latitude and longitude must be provided together.',
      path: hasLat ? ['lng'] : ['lat'],
    })
  }
}

export const ChatSessionInput = z
  .object({
    venueId: z.string().min(1).max(200),
    anonymousToken: z.string().uuid(),
    visitorId: z.string().uuid().optional(),
    entrySurface: VisitorEntrySurfaceInput.optional(),
    secondLayerKey: z.string().uuid().optional(),
    ...guestCoordinatesShape,
  })
  .strict()
  .superRefine(validateGuestCoordinates)

export const ChatSendInput = z
  .object({
    operationId: z.string().uuid().optional(),
    venueId: z.string().min(1).max(200),
    anonymousToken: z.string().uuid(),
    visitorId: z.string().uuid().optional(),
    entrySurface: VisitorEntrySurfaceInput.optional(),
    secondLayerKey: z.string().uuid().optional(),
    entryPlaceId: z.string().trim().min(1).max(191).optional(),
    message: z.string().trim().min(1).max(1000),
    responseIntent: z.enum(['DEFAULT', 'EXPAND']).optional(),
    visitContext: GuestVisitContextInput.optional(),
    ...guestCoordinatesShape,
    language: SupportedChatLanguageInput.optional(),
  })
  .strict()
  .superRefine(validateGuestCoordinates)

export const ChatHistoryInput = z
  .object({
    venueId: z.string().min(1).max(200),
    anonymousToken: z.string().uuid(),
    operationId: z.string().uuid().optional(),
    secondLayerKey: z.string().uuid().optional(),
  })
  .strict()
