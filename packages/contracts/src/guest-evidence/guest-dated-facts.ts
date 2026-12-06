const DATE_MONTH =
  '(?:January|February|March|April|May|June|July|August|September|October|November|December)'
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

function dateTerms(year: number, month: number, day: number): string[] | null {
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null
  const name = MONTHS[month - 1]!
  return [
    `${name} ${day}, ${year}`,
    `${name} ${day} ${year}`,
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  ]
}

type CalendarDate = { year: number; month: number; day: number }
type GuestDateMention = { date: CalendarDate | null; text: string; index: number }
/** Exact calendar dates a visitor stated, for lexical retrieval only. */
export type GuestStatedDates = {
  kind: 'single' | 'list' | 'range'
  dates: CalendarDate[]
  terms: string[]
  /** Visitor text that named the dates, removed before subject concepts are built. */
  spans: string[]
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTH_ABBREVIATIONS = '(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\.?'
const WEEKDAY_NAME = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)'
const STATED_DATE = new RegExp(
  `(?:\\b(${WEEKDAY_NAME}),?\\s+(?:the\\s+)?)?(?:\\b(${DATE_MONTH}|${MONTH_ABBREVIATIONS})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*(?:[:.]\\d|am\\b|pm\\b|a\\.m|p\\.m|%|percent|minutes?|hours?|years?|months?|days?))(?:,?\\s+(20\\d{2})\\b)?|\\b(20\\d{2})-(\\d{2})-(\\d{2})\\b)`,
  'giu',
)
// Date forms this parser does not resolve. Their presence makes the stated dates unclear.
const UNRESOLVED_DATE_FORM = new RegExp(
  `\\b\\d{1,2}/\\d{1,2}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${DATE_MONTH}\\b|\\bthe\\s+\\d{1,2}(?:st|nd|rd|th)\\b|\\b(?:today|tonight|tomorrow|yesterday)\\b`,
  'iu',
)
// A date introduced by one of these words is a boundary or an exclusion, not a visit day.
const DATE_RELATION_BEFORE =
  /\b(?:after|before|following|prior to|until|till|through|thru|from|since|except|not|instead of|other than|than)\s*$/iu
const RANGE_DAYS_LIMIT = 14
const CHOICE_BETWEEN =
  /\b(?:decid\w*|choos\w*|chose|pick\w*|either|torn|which (?:day|date|one)|better day)\b/iu
const DAY_MS = 86_400_000

function calendarDate(year: number, month: number, day: number): CalendarDate | null {
  return dateTerms(year, month, day) ? { year, month, day } : null
}
function dateUtc(date: CalendarDate): number {
  return Date.UTC(date.year, date.month - 1, date.day)
}
function dateFromUtc(ms: number): CalendarDate {
  const value = new Date(ms)
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() }
}
function weekdayOf(date: CalendarDate): number {
  return new Date(dateUtc(date)).getUTCDay()
}
function monthNumber(name: string): number {
  const prefix = name.toLowerCase().replace('.', '').slice(0, 3)
  return MONTHS.findIndex((month) => month.startsWith(prefix)) + 1
}

/**
 * Resolves a month and day without a year only when the conversation clock makes it clear:
 * a stated weekday that matches exactly one nearby year, or the next occurrence within about
 * six months. The clock day is widened by one day so every venue time zone is covered.
 */
function inferYear(month: number, day: number, weekday: number | null, clock?: Date | null) {
  if (!clock || Number.isNaN(clock.getTime())) return null
  const today = Date.UTC(clock.getUTCFullYear(), clock.getUTCMonth(), clock.getUTCDate()) - DAY_MS
  const candidates = [-1, 0, 1]
    .map((offset) => calendarDate(clock.getUTCFullYear() + offset, month, day))
    .filter((date): date is CalendarDate => date !== null)
  const near =
    weekday === null
      ? candidates.filter((date) => dateUtc(date) >= today && dateUtc(date) <= today + 200 * DAY_MS)
      : candidates.filter(
          (date) =>
            weekdayOf(date) === weekday &&
            dateUtc(date) >= today - 60 * DAY_MS &&
            dateUtc(date) <= today + 366 * DAY_MS,
        )
  return near.length === 1 ? near[0]! : null
}

function statedDateMentions(text: string, clock?: Date | null): GuestDateMention[] {
  return [...text.matchAll(STATED_DATE)].map((match) => {
    const weekday = match[1] ? WEEKDAYS.indexOf(match[1].toLowerCase()) : null
    let date: CalendarDate | null
    if (match[5]) date = calendarDate(Number(match[5]), Number(match[6]), Number(match[7]))
    else {
      const month = monthNumber(match[2]!)
      const day = Number(match[3])
      date = match[4]
        ? calendarDate(Number(match[4]), month, day)
        : inferYear(month, day, weekday, clock)
    }
    // A stated weekday that disagrees with the date is a conflict, never a guess.
    if (date && weekday !== null && weekdayOf(date) !== weekday) date = null
    return { date, text: match[0], index: match.index! }
  })
}

function termsFor(dates: CalendarDate[]): string[] {
  return [...new Set(dates.flatMap((date) => dateTerms(date.year, date.month, date.day)!))]
}

/**
 * The one shared parser for exact dates a visitor stated in one message: a single date, a short
 * "and" list, or a bounded "between X and Y" interval (every day in it, never just the two ends).
 * Unresolvable years, conflicting weekdays, alternatives, open ranges and other date forms
 * return null so retrieval falls back to ordinary words.
 */
export function guestStatedDates(text: string, clock?: Date | null): GuestStatedDates | null {
  const mentions = statedDateMentions(text, clock)
  if (mentions.length === 0 || mentions.length > 3) return null
  let remaining = text
  for (const mention of mentions) remaining = remaining.replace(mention.text, ' ')
  if (UNRESOLVED_DATE_FORM.test(remaining) || /\b20\d{2}\b/u.test(remaining)) return null
  for (const mention of mentions) {
    if (DATE_RELATION_BEFORE.test(text.slice(Math.max(0, mention.index - 24), mention.index)))
      if (!/\bbetween\s*$/iu.test(text.slice(0, mention.index))) return null
  }
  const glue = (index: number) =>
    text.slice(
      mentions[index - 1]!.index + mentions[index - 1]!.text.length,
      mentions[index]!.index,
    )
  const betweenBefore = (index: number) =>
    /\bbetween\s+(?:(?:on|the)\s+)?$/iu.test(text.slice(0, mentions[index]!.index))
  if (mentions.length === 2 && betweenBefore(0) && /^\s*,?\s*and\s+(?:on\s+)?$/iu.test(glue(1))) {
    let [start, end] = [mentions[0]!.date, mentions[1]!.date]
    const parts = (mention: GuestDateMention) => ({
      month: monthNumber(
        mention.text.match(new RegExp(`${DATE_MONTH}|${MONTH_ABBREVIATIONS}`, 'iu'))?.[0] ?? '',
      ),
      day: Number(mention.text.replace(/20\d{2}/u, '').match(/\d{1,2}/u)?.[0]),
      weekday: mention.text.match(new RegExp(WEEKDAY_NAME, 'iu'))?.[0]?.toLowerCase() ?? null,
    })
    // "between November 7 and November 9, 2026": one trailing year covers both ends.
    if (
      !start &&
      end &&
      /\b20\d{2}\b/u.test(mentions[1]!.text) &&
      !/\b20\d{2}\b/u.test(mentions[0]!.text)
    ) {
      const { month, day, weekday } = parts(mentions[0]!)
      for (const year of [end.year, end.year - 1]) {
        const candidate = month ? calendarDate(year, month, day) : null
        if (candidate && dateUtc(candidate) <= dateUtc(end)) {
          start = weekday && WEEKDAYS[weekdayOf(candidate)] !== weekday ? null : candidate
          break
        }
      }
    }
    // "between December 30 and January 2": an end without a year rolls into the next year.
    if (start && !end && !/\b20\d{2}\b/u.test(mentions[1]!.text)) {
      const { month, day, weekday } = parts(mentions[1]!)
      for (const year of [start.year, start.year + 1]) {
        const candidate = month ? calendarDate(year, month, day) : null
        if (candidate && dateUtc(candidate) >= dateUtc(start)) {
          end = weekday && WEEKDAYS[weekdayOf(candidate)] !== weekday ? null : candidate
          break
        }
      }
    }
    if (start && end && !/\b20\d{2}\b/u.test(mentions[1]!.text) && dateUtc(end) < dateUtc(start)) {
      const rolled = calendarDate(end.year + 1, end.month, end.day)
      end = rolled && dateUtc(rolled) - dateUtc(start) < RANGE_DAYS_LIMIT * DAY_MS ? rolled : end
    }
    if (!start || !end) return null
    const span = (dateUtc(end) - dateUtc(start)) / DAY_MS
    if (span < 1 || span >= RANGE_DAYS_LIMIT) return null
    // "Deciding between Sunday and Saturday" names two candidate days, not an interval.
    if (CHOICE_BETWEEN.test(text)) {
      const dates = [start, end]
      return { kind: 'list', dates, terms: termsFor(dates), spans: mentions.map((m) => m.text) }
    }
    const dates = Array.from({ length: span + 1 }, (_, offset) =>
      dateFromUtc(dateUtc(start!) + offset * DAY_MS),
    )
    return { kind: 'range', dates, terms: termsFor(dates), spans: mentions.map((m) => m.text) }
  }
  if (mentions.some((mention) => !mention.date)) return null
  if (/\bbetween\b|\bor\b|[-–—]\s*\d|\bto\s+\d/iu.test(remaining)) return null
  for (let index = 1; index < mentions.length; index++) {
    if (!/^\s*(?:,\s*)?(?:and|&)?\s*(?:(?:on|for)\s+)?$/iu.test(glue(index))) return null
  }
  const dates = mentions.map((mention) => mention.date!)
  return {
    kind: dates.length === 1 ? 'single' : 'list',
    dates,
    terms: termsFor(dates),
    spans: mentions.map((mention) => mention.text),
  }
}
