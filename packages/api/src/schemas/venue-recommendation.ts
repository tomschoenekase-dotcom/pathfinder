import { z } from 'zod'

// Client-safe: no @pathfinder/db import.

export {
  CatalogAvailabilityInput,
  CatalogCategoryInput,
  CatalogHoursInput,
  CatalogItemFieldsInput,
  CommercialPriorityInput,
  VerifiedListInput,
} from '@pathfinder/contracts/venue-catalog'
import {
  CatalogItemFieldsInput,
  CommercialPriorityInput,
} from '@pathfinder/contracts/venue-catalog'

export const VenueRecommendationVenueInput = z.object({ venueId: z.string().cuid() }).strict()

export const UpsertCatalogItemInput = z
  .object({
    venueId: z.string().cuid(),
    /** Present to update; omit to create. */
    itemId: z.string().cuid().optional(),
    /** Required when updating: optimistic concurrency on the item version. */
    expectedVersion: z.number().int().min(1).optional(),
    /** Stable identifier within the venue; fixed at creation. */
    stableKey: z
      .string()
      .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u)
      .min(2)
      .max(100)
      .optional(),
    fields: CatalogItemFieldsInput,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.itemId === undefined && value.stableKey === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['stableKey'],
        message: 'A new item needs a stable key',
      })
    if (value.itemId !== undefined && value.expectedVersion === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['expectedVersion'],
        message: 'Updating an item needs its current version',
      })
  })

export const ArchiveCatalogItemInput = z
  .object({
    venueId: z.string().cuid(),
    itemId: z.string().cuid(),
    expectedVersion: z.number().int().min(1),
  })
  .strict()

export const SetCatalogItemPriorityInput = z
  .object({
    venueId: z.string().cuid(),
    itemId: z.string().cuid(),
    priority: CommercialPriorityInput,
  })
  .strict()

export const UpsertRecommendationPolicyInput = z
  .object({
    venueId: z.string().cuid(),
    /** Required when a policy already exists. */
    expectedVersion: z.number().int().min(1).optional(),
    enabled: z.boolean(),
    maxBoost: z.number().int().min(0).max(10),
    // PROPOSED test setting: default 1 until the operator confirms a different cap.
    maxUnsolicitedPerSession: z.number().int().min(1).max(3).default(1),
    factMaxAgeDays: z.number().int().min(1).max(365).default(30),
    availabilityMaxAgeHours: z.number().int().min(1).max(168).default(24),
    expiresAt: z.coerce.date().nullable().default(null),
    ownerLabel: z.string().trim().min(1).max(200),
  })
  .strict()

export const RecommendationMeasurementInput = z
  .object({ venueId: z.string().cuid(), days: z.number().int().min(1).max(90).default(30) })
  .strict()
