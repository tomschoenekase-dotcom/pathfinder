import { z } from 'zod'

/**
 * Guest-safe catalog item facts, shared by the dashboard, the API and the operator MCP so every
 * writer validates an item the same way. Commercial priority is staff-only and lives beside, not
 * inside, these facts.
 */

export const CatalogCategoryInput = z.enum(['cold_drink', 'hot_drink', 'snack', 'meal', 'other'])
export const CatalogAvailabilityInput = z.enum(['AVAILABLE', 'UNAVAILABLE', 'UNKNOWN'])
export const CommercialPriorityInput = z.enum(['LOW', 'NORMAL', 'HIGH'])

const text = (max: number) => z.string().trim().min(1).max(max)
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, 'Use 24-hour HH:MM')
const monthDay = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/u, 'Use MM-DD')

function validTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** `unknown` is not the same as verified "none": a known list may be empty, an unknown one has no values. */
export const VerifiedListInput = z
  .object({ status: z.enum(['known', 'unknown']), values: z.array(text(80)).max(40) })
  .strict()
  .refine((list) => list.status === 'known' || list.values.length === 0, {
    message: 'An unknown list must not carry values',
  })

export const CatalogHoursInput = z
  .object({
    timeZone: z.string().refine(validTimeZone, 'Unknown IANA time zone'),
    windows: z
      .array(
        z
          .object({
            days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
            open: hhmm,
            close: hhmm,
          })
          .strict()
          .refine((window) => window.close > window.open, {
            message: 'Close must be later than open on the same day',
          }),
      )
      .min(1)
      .max(14),
  })
  .strict()

function catalogItemFields<D extends z.ZodType>(date: D) {
  return z
    .object({
      category: CatalogCategoryInput,
      name: text(200),
      description: text(2000).nullable().default(null),
      placeId: z.string().cuid().nullable().default(null),
      routeNote: text(500).nullable().default(null),
      priceMinor: z.number().int().min(0).max(10_000_000).nullable().default(null),
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/u)
        .nullable()
        .default(null),
      sizeLabel: text(64).nullable().default(null),
      priceObservedAt: date.nullable().default(null),
      effectiveFrom: date.nullable().default(null),
      effectiveUntil: date.nullable().default(null),
      availability: CatalogAvailabilityInput.default('UNKNOWN'),
      availabilityObservedAt: date.nullable().default(null),
      hours: CatalogHoursInput.nullable().default(null),
      seasonalWindows: z
        .array(z.object({ start: monthDay, end: monthDay }).strict())
        .max(6)
        .default([]),
      ingredients: VerifiedListInput.prefault({ status: 'unknown', values: [] }),
      allergens: VerifiedListInput.prefault({ status: 'unknown', values: [] }),
      dietary: z
        .record(z.string().regex(/^[a-z_]{2,32}$/u), z.enum(['yes', 'no', 'unknown']))
        .prefault({}),
      sources: z
        .array(
          z
            .object({
              label: text(200),
              url: z.string().url().max(2000).optional(),
            })
            .strict(),
        )
        .max(10)
        .default([]),
      lastVerifiedAt: date.nullable().default(null),
      allowedClaims: z.array(text(200)).max(10).default([]),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.priceMinor !== null && (!value.currency || !value.priceObservedAt)) {
        ctx.addIssue({
          code: 'custom',
          path: ['priceObservedAt'],
          message: 'A price needs a currency and the date it was observed',
        })
      }
      if (value.availability !== 'UNKNOWN' && !value.availabilityObservedAt) {
        ctx.addIssue({
          code: 'custom',
          path: ['availabilityObservedAt'],
          message: 'Availability needs the time it was observed',
        })
      }
      if (
        value.effectiveFrom &&
        value.effectiveUntil &&
        value.effectiveUntil <= value.effectiveFrom
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['effectiveUntil'],
          message: 'Effective end must be after the start',
        })
      }
    })
}

/** Item facts as the dashboard and API accept them: dates may be Date objects or ISO strings. */
export const CatalogItemFieldsInput = catalogItemFields(z.coerce.date())

/** The same facts on the wire (operator MCP): dates are ISO-8601 strings. */
export const CatalogItemFieldsWire = catalogItemFields(z.iso.datetime({ offset: true }))

export type CatalogItemFields = z.output<typeof CatalogItemFieldsInput>
export type CatalogItemFieldsWireValue = z.output<typeof CatalogItemFieldsWire>

type CatalogItemRow = Readonly<{
  category: string
  name: string
  description: string | null
  placeId: string | null
  routeNote: string | null
  priceMinor: number | null
  currency: string | null
  sizeLabel: string | null
  priceObservedAt: Date | null
  effectiveFrom: Date | null
  effectiveUntil: Date | null
  availability: string
  availabilityObservedAt: Date | null
  hours: unknown
  seasonalWindows: unknown
  ingredients: unknown
  allergens: unknown
  dietary: unknown
  sources: unknown
  lastVerifiedAt: Date | null
  allowedClaims: unknown
}>

/**
 * A stored item as wire fields: the exact object CatalogItemFieldsWire accepts, so a reader can
 * edit it and send it back whole. Stored empty hours mean "no hours", which the wire form calls null.
 */
export function catalogItemFieldsFromRow(row: CatalogItemRow): Record<string, unknown> {
  const iso = (value: Date | null) => value?.toISOString() ?? null
  const hours =
    row.hours && typeof row.hours === 'object' && Object.keys(row.hours).length > 0
      ? row.hours
      : null
  return {
    category: row.category,
    name: row.name,
    description: row.description,
    placeId: row.placeId,
    routeNote: row.routeNote,
    priceMinor: row.priceMinor,
    currency: row.currency,
    sizeLabel: row.sizeLabel,
    priceObservedAt: iso(row.priceObservedAt),
    effectiveFrom: iso(row.effectiveFrom),
    effectiveUntil: iso(row.effectiveUntil),
    availability: row.availability,
    availabilityObservedAt: iso(row.availabilityObservedAt),
    hours,
    seasonalWindows: row.seasonalWindows ?? [],
    ingredients: row.ingredients,
    allergens: row.allergens,
    dietary: row.dietary ?? {},
    sources: row.sources ?? [],
    lastVerifiedAt: iso(row.lastVerifiedAt),
    allowedClaims: row.allowedClaims ?? [],
  }
}
