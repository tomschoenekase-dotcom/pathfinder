// Focus helpers used by evidence assembly: which kinds of fact a question asks about, whether a
// record states each kind, and the few closure and last-open date boundaries that records state
// unambiguously.
//
// Why this exists (2026-10-30 regression traces): wrong answers were mostly binding errors, not
// retrieval misses. A status, rule, price or date from one record attached to a neighbour. These
// helpers let assembly say which asked-about facts a record does not state, and restate dates
// the records already give. They never hide, rewrite or judge a record, and add no model call.
// The earlier prompt-side focus block (GUEST_CHAT_FOCUS_FACTS) was dropped after held-out
// evaluation and is in git history.

export type GuestFocusAttribute = 'price' | 'height' | 'age' | 'adult' | 'hours' | 'speed'

const ATTRIBUTE_LABEL: Record<GuestFocusAttribute, string> = {
  price: 'a price',
  height: 'a height rule or measurement',
  age: 'an age rule',
  adult: 'an adult or companion rule',
  hours: 'hours or an open/closed status',
  speed: 'a speed',
}

// What the visitor asked about. Deliberately narrow: a missed class only means no note.
const QUESTION_ATTRIBUTE: Record<GuestFocusAttribute, RegExp> = {
  price: /\b(?:price|prices|cost|costs|how much|fee|fees|charge|pay|paying)\b|\$/iu,
  height: /\b(?:tall|height|inches|inch|cm|centimet(?:er|re)s?|short)\b/iu,
  age: /\b(?:age|ages|aged|how old|year[- ]old|years? old|yrs?)\b/iu,
  adult:
    /\b(?:adults?|alone|accompan\w*|supervis\w*|companion|chaperon\w*|by (?:him|her|them)sel(?:f|ves)|with (?:me|us|a parent|an adult))\b/iu,
  hours:
    /\b(?:open|opens|opening|close|closes|closed|closing|hours|today|tonight|tomorrow|this weekend|still running|running)\b/iu,
  speed: /\b(?:fast|faster|fastest|speed|mph|km\/h)\b/iu,
}

// Whether a record states that kind of fact at all. Generous on purpose: a false "stated" only
// suppresses a note, while a false "not stated" would wrongly call a fact unknown.
const RECORD_ATTRIBUTE: Record<GuestFocusAttribute, RegExp> = {
  price: /\$\s?\d|\bfree\b|\bno charge\b|\bincluded\b|\bincludes\b/iu,
  height: /\bheight\b|\btall\b|\b\d+(?:\.\d+)?\s?(?:in\b|inch|inches|cm\b|")/iu,
  age: /\bages?\b|\baged\b|\byears? old\b|\b\d+\s?\+|\bunder \d+\b|\b\d+ and (?:older|over|up)\b/iu,
  adult: /\badults?\b|\baccompan\w*|\bcompanion|\bsupervis\w*|\bchaperon\w*|\bguardian/iu,
  hours:
    /\b\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)|\bnoon\b|\bmidnight\b|\bhours\b|\bopen\w*\b|\bclos\w*\b|\bseason\b|\bdaily\b/iu,
  speed: /\bmph\b|\bkm\/h\b|\bspeed\b/iu,
}

// "Ask staff about opening hours" or "confirm the current price" defers a fact; it does not
// state it, so such clauses are removed before testing whether a record states that fact.
const DEFERRAL =
  /\b(?:ask|check|confirm|call|contact|verify)\b[^.;\n]{0,60}?\b(?:hours|opening|times?|schedule|price|prices|cost|rules?|requirements?|availability|status)\b[^.;\n]*/giu

function statesAttribute(text: string, attribute: GuestFocusAttribute): boolean {
  return RECORD_ATTRIBUTE[attribute].test(text.replace(DEFERRAL, ' '))
}

/** Whether a record's text states that kind of fact at all (shared with evidence assembly). */
export const guestFocusStatesAttribute = statesAttribute

export const GUEST_FOCUS_ATTRIBUTE_LABEL: Readonly<Record<GuestFocusAttribute, string>> =
  ATTRIBUTE_LABEL

export function guestFocusAskedAttributes(question: string): GuestFocusAttribute[] {
  return (Object.keys(QUESTION_ATTRIBUTE) as GuestFocusAttribute[]).filter((attribute) =>
    QUESTION_ATTRIBUTE[attribute].test(question),
  )
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DATE = String.raw`(${MONTH_NAMES.join('|')})\s+(\d{1,2}),\s+(\d{4})`

function parseDate(month: string, day: string, year: string): Date | null {
  const monthIndex = MONTH_NAMES.indexOf(month)
  const date = new Date(Date.UTC(Number(year), monthIndex, Number(day)))
  return monthIndex >= 0 && date.getUTCDate() === Number(day) ? date : null
}

function formatDate(date: Date): string {
  return `${WEEKDAYS[date.getUTCDay()]}, ${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000)
}

// Only phrasings whose meaning does not depend on reading "closes <date>" one way or the other.
const BOUNDARY_PATTERNS: ReadonlyArray<{ pattern: RegExp; note: (date: Date) => string }> = [
  {
    // "before the November 1, 2026 seasonal closure"
    pattern: new RegExp(
      String.raw`\bbefore the ${DATE}\s+(?:seasonal\s+|season\s+)?closure\b`,
      'giu',
    ),
    note: (date) =>
      `the closure date is ${formatDate(date)}, so that day is not open; the last possible open day is ${formatDate(addDays(date, -1))}.`,
  },
  {
    // "closed for the 2026 season after October 25, 2026"
    pattern: new RegExp(
      String.raw`\bclosed(?:\s+(?:temporarily|permanently|for (?:the )?(?:\d{4} )?season))?\s+after ${DATE}`,
      'giu',
    ),
    note: (date) =>
      `the last listed open day is ${formatDate(date)}; closed from ${formatDate(addDays(date, 1))}.`,
  },
  {
    // "closed from November 3, 2026"
    pattern: new RegExp(
      String.raw`\bclosed(?:\s+(?:temporarily|permanently|for (?:the )?(?:\d{4} )?season))?\s+(?:from|starting|beginning|as of|on and after)\s+${DATE}`,
      'giu',
    ),
    note: (date) =>
      `closed on ${formatDate(date)} and after it, unless a record gives a reopening date.`,
  },
]

// The clause a boundary came from. A record can list several things ("Gift shop: temporarily
// closed as of ..."), so a note must name what its own clause names, never the whole record.
function sourceClause(text: string, start: number, end: number): string {
  // Not back to "; ": in "Shell Stand: souvenir cart; closed as of ..." the subject is before it.
  const before = Math.max(text.lastIndexOf('\n', start), text.lastIndexOf('. ', start))
  const after = [text.indexOf('\n', end), text.indexOf('. ', end), text.indexOf('; ', end)]
    .filter((index) => index >= 0)
    .reduce((first, index) => Math.min(first, index), text.length)
  const clause = text
    .slice(before + 1, after)
    .trim()
    .replace(/\s+/gu, ' ')
  return clause.length > 220 ? `${clause.slice(0, 217)}...` : clause
}

export function guestFocusDateBoundaryNotes(text: string): string[] {
  // A separately authored condition may govern the preceding closure. Without a parsed binding
  // we cannot safely turn that closure into an unconditional computed boundary.
  if (/^\s*(?:Conditions?|Exceptions?|This (?:closure|restriction|applies))\b/imu.test(text))
    return []
  const notes = new Set<string>()
  for (const { pattern, note } of BOUNDARY_PATTERNS)
    for (const match of text.matchAll(pattern)) {
      // A bounded closure or an exception is not an indefinite closure. Preserve its source
      // wording instead of discarding the end date or weekday/conditional restriction.
      const tail = text.slice(match.index! + match[0].length).split(/\r?\n/u)[0] ?? ''
      const clauseText = sourceClause(text, match.index!, match.index! + match[0].length)
      // No unparsed suffix may be discarded: durations, daily windows and noon starts change
      // the boundary. A truncated subject clause can also hide a qualifier, so leave it prose.
      if (!/^[\s.!?;]*$/u.test(tail) || clauseText.endsWith('...')) continue
      if (
        /\b(?:if|unless|except|when|only|every|each|not|never|may|might|could|would|should)\b/iu.test(
          clauseText,
        )
      )
        continue
      if (
        /\b(?:sundays?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|weekends?|weekdays?)\b/iu.test(
          clauseText,
        )
      )
        continue
      const date = parseDate(match[1]!, match[2]!, match[3]!)
      if (date) notes.add(`For "${clauseText.replaceAll('"', "'")}": ${note(date)}`)
    }
  return [...notes]
}
