'use client'

import {
  OUTREACH_VIEWS,
  ProspectOutreachHistorySummary,
  type OutreachView,
} from './ProspectOutreachHistorySummary'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Building2,
  CalendarClock,
  CheckSquare2,
  Filter,
  Layers3,
  Plus,
  Search,
  Star,
} from 'lucide-react'

import { useTRPCClient } from '../../lib/trpc'
import { runBoundedClientRequest } from '../../lib/bounded-client-request'
import {
  defaultProspectGoodFitRules,
  prospectGoodFitRulesSchema,
  type ProspectGoodFitRules,
  type ProspectSizeClass,
} from '@pathfinder/contracts/prospect-size'

const PROSPECT_READ_TIMEOUT_MS = 15_000

const STAGES = [
  'DISCOVERED',
  'RESEARCHED',
  'NEEDS_REVIEW',
  'READY_FOR_OUTREACH',
  'CONTACTED',
  'FOLLOW_UP_DUE',
  'REPLIED',
  'CONVERSATION',
  'QUALIFIED',
  'PROPOSAL_DECISION',
  'WON',
  'LOST',
  'PARKED',
  'DO_NOT_CONTACT',
] as const
type Stage = (typeof STAGES)[number]
type Priority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'
type Tier = 'STANDARD' | 'HIGH_VALUE' | 'STRATEGIC'
type EmailReadiness = 'READY' | 'MISSING' | 'SUPPRESSED'
type Territory = { id: string; name: string; code: string; region: string | null }
type DirectoryResult = Awaited<
  ReturnType<ReturnType<typeof useTRPCClient>['admin']['listProspects']['query']>
>
type SavedView = Awaited<
  ReturnType<ReturnType<typeof useTRPCClient>['admin']['listProspectSavedViews']['query']>
>[number]

const GOOD_FIT_SWITCHES = [
  ['requireTerritory', 'Require an assigned territory'],
  ['excludeEnterpriseDeferral', 'Exclude enterprise deferrals'],
  ['excludeOutboundCorrespondence', 'Exclude recorded outbound correspondence'],
  ['excludeCampaignMembership', 'Exclude campaign membership'],
  ['excludeDrafts', 'Exclude outreach drafts'],
  ['excludeOpenOrConfirmedDuplicates', 'Exclude open or confirmed duplicates'],
  ['excludeStadiumArena', 'Exclude stadiums and arenas'],
  ['excludeNonVenue', 'Exclude confirmed non-venues'],
] as const

function label(value: string) {
  return value
    .toLowerCase()
    .split('_')
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(' ')
}

export function ProspectDirectory({
  fixture,
  outreachAvailable = false,
}: {
  fixture?: { result: DirectoryResult; savedViews?: SavedView[] }
  outreachAvailable?: boolean
} = {}) {
  const client = useTRPCClient()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [search, setSearch] = useState(() => searchParams.get('search') ?? '')
  const [stage, setStage] = useState<Stage | ''>(() => {
    const value = searchParams.get('stage')
    return STAGES.includes(value as Stage) ? (value as Stage) : ''
  })
  const [priority, setPriority] = useState<Priority | ''>(() => {
    const value = searchParams.get('priority')
    return ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(value ?? '') ? (value as Priority) : ''
  })
  const [tier, setTier] = useState<Tier | ''>(() => {
    const value = searchParams.get('tier')
    return ['STANDARD', 'HIGH_VALUE', 'STRATEGIC'].includes(value ?? '') ? (value as Tier) : ''
  })
  const [emailReadiness, setEmailReadiness] = useState<EmailReadiness | ''>(() => {
    const value = searchParams.get('emailReadiness')
    return ['READY', 'MISSING', 'SUPPRESSED'].includes(value ?? '') ? (value as EmailReadiness) : ''
  })
  const [outreachView, setOutreachView] = useState<OutreachView | ''>(() => {
    const value = searchParams.get('outreachView') ?? ''
    return value in OUTREACH_VIEWS ? (value as OutreachView) : ''
  })
  const [goodFit, setGoodFit] = useState(() => searchParams.get('goodFit') === 'true')
  const [goodFitRules, setGoodFitRules] = useState<ProspectGoodFitRules>(
    defaultProspectGoodFitRules,
  )
  const [categoryDraft, setCategoryDraft] = useState(
    defaultProspectGoodFitRules.supportedCategories.join('\n'),
  )
  const [priorityDraft, setPriorityDraft] = useState(defaultProspectGoodFitRules.founderPriority)
  const [buyerDraft, setBuyerDraft] = useState(
    defaultProspectGoodFitRules.buyerAttainabilityAnyOf.join('\n'),
  )
  const [territoryId, setTerritoryId] = useState(() => searchParams.get('territoryId') ?? '')
  const [territories, setTerritories] = useState<Territory[]>([])
  const [nextAction, setNextAction] = useState<'OVERDUE' | 'UPCOMING' | 'NONE' | ''>(() => {
    const value = searchParams.get('nextAction')
    return ['OVERDUE', 'UPCOMING', 'NONE'].includes(value ?? '')
      ? (value as 'OVERDUE' | 'UPCOMING' | 'NONE')
      : ''
  })
  const [result, setResult] = useState<DirectoryResult | null>(fixture?.result ?? null)
  const [savedViews, setSavedViews] = useState<SavedView[]>(fixture?.savedViews ?? [])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(!fixture)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const [campaignOpen, setCampaignOpen] = useState(false)
  const [campaignName, setCampaignName] = useState('')
  const [notice, setNotice] = useState('')
  const campaignDialogRef = useRef<HTMLDivElement>(null)
  const campaignNameRef = useRef<HTMLInputElement>(null)
  const campaignTriggerRef = useRef<HTMLButtonElement>(null)
  const savedViewsReadAbort = useRef<AbortController | null>(null)
  const directoryReadAbort = useRef<AbortController | null>(null)
  const loadMoreReadAbort = useRef<AbortController | null>(null)
  const loadMoreReadInFlight = useRef(false)

  const filters = useMemo(
    () => ({
      ...(outreachView ? { outreachView } : {}),
      ...(search.trim() ? { search: search.trim() } : {}),
      ...(stage ? { stage } : {}),
      ...(priority ? { priority } : {}),
      ...(tier ? { relationshipTier: tier } : {}),
      ...(emailReadiness ? { emailReadiness } : {}),
      ...(nextAction ? { nextAction } : {}),
      ...(goodFit ? { goodFit: true, goodFitRules } : {}),
      ...(territoryId ? { territoryId } : {}),
    }),
    [
      outreachView,
      emailReadiness,
      goodFit,
      goodFitRules,
      nextAction,
      priority,
      search,
      stage,
      territoryId,
      tier,
    ],
  )

  useEffect(() => {
    const next = new URLSearchParams(searchParams.toString())
    const values = {
      outreachView,
      search: search.trim(),
      stage,
      priority,
      tier,
      emailReadiness,
      nextAction,
      goodFit: goodFit ? 'true' : '',
      territoryId,
    }
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    const query = next.toString()
    if (query !== searchParams.toString())
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }, [
    outreachView,
    emailReadiness,
    goodFit,
    nextAction,
    pathname,
    priority,
    router,
    search,
    searchParams,
    stage,
    territoryId,
    tier,
  ])

  useEffect(() => {
    if (fixture) return
    const controller = new AbortController()
    void runBoundedClientRequest({
      parentSignal: controller.signal,
      timeoutMs: PROSPECT_READ_TIMEOUT_MS,
      request: (signal) => client.admin.listProspectTerritories.query(undefined, { signal }),
    })
      .then(setTerritories)
      .catch(() => undefined)
    return () => {
      controller.abort()
    }
  }, [client, fixture])

  useEffect(() => {
    if (fixture) return
    savedViewsReadAbort.current?.abort()
    const controller = new AbortController()
    savedViewsReadAbort.current = controller
    void runBoundedClientRequest({
      parentSignal: controller.signal,
      timeoutMs: PROSPECT_READ_TIMEOUT_MS,
      request: (signal) => client.admin.listProspectSavedViews.query(undefined, { signal }),
    })
      .then(setSavedViews)
      .catch(() => undefined)
      .finally(() => {
        if (savedViewsReadAbort.current === controller) savedViewsReadAbort.current = null
      })
    return () => {
      savedViewsReadAbort.current?.abort()
    }
  }, [client, fixture])
  useEffect(() => {
    if (fixture) return
    directoryReadAbort.current?.abort()
    loadMoreReadAbort.current?.abort()
    loadMoreReadAbort.current = null
    loadMoreReadInFlight.current = false
    setLoadingMore(false)
    let current = true
    const controller = new AbortController()
    directoryReadAbort.current = controller
    const timeout = window.setTimeout(
      () => {
        setLoading(true)
        setFailed(false)
        void runBoundedClientRequest({
          parentSignal: controller.signal,
          timeoutMs: PROSPECT_READ_TIMEOUT_MS,
          request: (signal) =>
            client.admin.listProspects.query({ ...filters, limit: 100 }, { signal }),
        })
          .then((value) => {
            if (current) {
              setResult(value)
              setSelected(new Set())
            }
          })
          .catch(() => {
            if (current) setFailed(true)
          })
          .finally(() => {
            if (current) setLoading(false)
            if (directoryReadAbort.current === controller) directoryReadAbort.current = null
          })
      },
      search ? 180 : 0,
    )
    return () => {
      current = false
      window.clearTimeout(timeout)
      controller.abort()
      loadMoreReadAbort.current?.abort()
      loadMoreReadAbort.current = null
      loadMoreReadInFlight.current = false
    }
  }, [client, filters, fixture, search])

  useEffect(() => {
    if (!campaignOpen) return
    const previousOverflow = document.body.style.overflow
    const trigger = campaignTriggerRef.current
    document.body.style.overflow = 'hidden'
    campaignNameRef.current?.focus()
    function handleDialogKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setCampaignOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const focusable = campaignDialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      )
      if (!focusable?.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', handleDialogKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleDialogKeyDown)
      trigger?.focus()
    }
  }, [campaignOpen])

  async function loadMore() {
    if (!result?.nextCursor || loadMoreReadInFlight.current) return
    loadMoreReadInFlight.current = true
    const controller = new AbortController()
    loadMoreReadAbort.current = controller
    setLoadingMore(true)
    try {
      const page = await runBoundedClientRequest({
        parentSignal: controller.signal,
        timeoutMs: PROSPECT_READ_TIMEOUT_MS,
        request: (signal) =>
          client.admin.listProspects.query(
            { ...filters, limit: 100, cursor: result.nextCursor! },
            { signal },
          ),
      })
      setResult({ items: [...result.items, ...page.items], nextCursor: page.nextCursor })
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (loadMoreReadAbort.current === controller) {
        loadMoreReadAbort.current = null
        loadMoreReadInFlight.current = false
        setLoadingMore(false)
      }
    }
  }

  function applyView(view: SavedView) {
    const value = view.filters as Record<string, unknown>
    setOutreachView(
      typeof value.outreachView === 'string' && value.outreachView in OUTREACH_VIEWS
        ? (value.outreachView as OutreachView)
        : '',
    )
    setSearch(typeof value.search === 'string' ? value.search : '')
    setStage(STAGES.includes(value.stage as Stage) ? (value.stage as Stage) : '')
    setPriority(
      ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(String(value.priority))
        ? (value.priority as Priority)
        : '',
    )
    setTier(
      ['STANDARD', 'HIGH_VALUE', 'STRATEGIC'].includes(String(value.relationshipTier))
        ? (value.relationshipTier as Tier)
        : '',
    )
    setEmailReadiness(
      ['READY', 'MISSING', 'SUPPRESSED'].includes(String(value.emailReadiness))
        ? (value.emailReadiness as EmailReadiness)
        : '',
    )
    setNextAction(
      ['OVERDUE', 'UPCOMING', 'NONE'].includes(String(value.nextAction))
        ? (value.nextAction as typeof nextAction)
        : '',
    )
    setGoodFit(value.goodFit === true)
    const parsedRules = prospectGoodFitRulesSchema.safeParse(value.goodFitRules)
    const rules = parsedRules.success ? parsedRules.data : defaultProspectGoodFitRules
    setGoodFitRules(rules)
    setCategoryDraft(rules.supportedCategories.join('\n'))
    setPriorityDraft(rules.founderPriority)
    setBuyerDraft(rules.buyerAttainabilityAnyOf.join('\n'))
    setTerritoryId(typeof value.territoryId === 'string' ? value.territoryId : '')
  }

  function applyGoodFitTextRules() {
    const next = {
      ...goodFitRules,
      supportedCategories: categoryDraft
        .split(/[\n,]/u)
        .map((item) => item.trim())
        .filter(Boolean),
      founderPriority: priorityDraft.trim(),
      buyerAttainabilityAnyOf: buyerDraft
        .split(/[\n,]/u)
        .map((item) => item.trim())
        .filter(Boolean),
    }
    const parsed = prospectGoodFitRulesSchema.safeParse(next)
    if (!parsed.success) {
      setNotice(
        'Good fit rules need at least one category and a founder priority; keep each value under 100 characters.',
      )
      return
    }
    setGoodFitRules(parsed.data)
    setNotice('Good fit rules updated. Save the current view to reuse them.')
  }

  function resetGoodFitRules() {
    setGoodFitRules(defaultProspectGoodFitRules)
    setCategoryDraft(defaultProspectGoodFitRules.supportedCategories.join('\n'))
    setPriorityDraft(defaultProspectGoodFitRules.founderPriority)
    setBuyerDraft(defaultProspectGoodFitRules.buyerAttainabilityAnyOf.join('\n'))
    setNotice('Default Good fit rules restored. Save the view to keep this choice.')
  }

  async function saveView() {
    const name = window.prompt('Name this view')?.trim()
    if (!name) return
    await client.admin.saveProspectView.mutate({
      name,
      filters,
      columns: ['organization', 'venue', 'stage', 'tier', 'next-action'],
      sort: {},
    })
    savedViewsReadAbort.current?.abort()
    const controller = new AbortController()
    savedViewsReadAbort.current = controller
    try {
      setSavedViews(
        await runBoundedClientRequest({
          parentSignal: controller.signal,
          timeoutMs: PROSPECT_READ_TIMEOUT_MS,
          request: (signal) => client.admin.listProspectSavedViews.query(undefined, { signal }),
        }),
      )
      setNotice(`Saved “${name}”`)
    } catch {
      if (!controller.signal.aborted)
        setNotice('The view may be saved, but its list did not refresh. Refresh before retrying.')
    } finally {
      if (savedViewsReadAbort.current === controller) savedViewsReadAbort.current = null
    }
  }

  async function createCampaign() {
    if (!campaignName.trim() || !selected.size) return
    const campaign = await client.admin.createProspectCampaign.mutate({
      name: campaignName.trim(),
      organizationIds: [...selected],
      cohortSnapshot: {
        filters,
        explicitOrganizationIds: [...selected],
        capturedAt: new Date().toISOString(),
      },
    })
    window.location.assign(`/admin/prospects/outreach/${campaign.id}`)
  }

  const allShownSelected =
    Boolean(result?.items.length) && result!.items.every((item) => selected.has(item.id))

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-sky-700">
            Venue intelligence CRM
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
            Prospect directory
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Search and segment the whole venue universe, then turn an exact reviewed cohort into
            outreach.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/admin/prospects/inbound"
            className="rounded-xl border border-sky-300 bg-sky-50 px-4 py-2.5 text-sm font-semibold text-sky-800 shadow-sm"
          >
            Inbound interest
          </Link>
          <Link
            href="/admin/prospects/new"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm"
          >
            Add prospect
          </Link>
          <Link
            href="/admin/prospects/pipeline"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm"
          >
            Pipeline
          </Link>
          {outreachAvailable ? (
            <Link
              href="/admin/prospects/outreach"
              className="rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white shadow-sm"
            >
              Outreach center
            </Link>
          ) : null}
          <Link
            href="/admin/prospects/imports"
            className="rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm"
          >
            Import spreadsheet
          </Link>
          <Link
            href="/admin/prospects/review-proposals"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm hover:bg-slate-50"
          >
            Review size proposals
          </Link>
          <a
            href="/api/admin/prospect-agent-snapshot"
            download
            title="Read-only copy for AI drafting. Save it to MachineWorkspaces\torchiko\crm-snapshots."
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm"
          >
            Download agent snapshot
          </a>
        </div>
      </div>

      {savedViews.length ? (
        <nav aria-label="Saved prospect views" className="flex flex-wrap items-center gap-2">
          <Star className="h-4 w-4 text-amber-500" aria-hidden="true" />
          {savedViews.map((view) => (
            <button
              type="button"
              key={view.id}
              onClick={() => applyView(view)}
              className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-sky-300"
            >
              {view.name}
            </button>
          ))}
        </nav>
      ) : null}

      <section
        className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
        aria-label="Prospect filters"
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-6">
          <label className="relative block xl:col-span-2">
            <span className="sr-only">Search prospects</span>
            <Search
              className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search organization, venue, domain…"
              className="min-h-11 w-full rounded-xl border border-slate-300 pl-9 pr-3 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
            />
          </label>
          <FilterSelect
            labelText="Stage"
            value={stage}
            onChange={(value) => setStage(value as Stage | '')}
            options={STAGES}
            empty="All stages"
          />
          <FilterSelect
            labelText="Priority"
            value={priority}
            onChange={(value) => setPriority(value as Priority | '')}
            options={['URGENT', 'HIGH', 'NORMAL', 'LOW']}
            empty="All priorities"
          />
          <FilterSelect
            labelText="Relationship tier"
            value={tier}
            onChange={(value) => setTier(value as Tier | '')}
            options={['STRATEGIC', 'HIGH_VALUE', 'STANDARD']}
            empty="All tiers"
          />
          <label className="block text-xs font-semibold text-slate-600">
            Outreach history
            <select
              aria-label="Outreach history"
              value={outreachView}
              onChange={(event) => setOutreachView(event.target.value as OutreachView | '')}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:ring-2 focus:ring-sky-500"
            >
              <option value="">Any outreach history</option>
              {Object.entries(OUTREACH_VIEWS).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <FilterSelect
            labelText="Email readiness"
            value={emailReadiness}
            onChange={(value) => setEmailReadiness(value as EmailReadiness | '')}
            options={['READY', 'MISSING', 'SUPPRESSED']}
            empty="Any email state"
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            aria-pressed={goodFit}
            onClick={() => setGoodFit((current) => !current)}
            className={`min-h-10 rounded-xl border px-3 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${goodFit ? 'border-sky-700 bg-sky-50 text-sky-900' : 'border-slate-300 text-slate-700'}`}
          >
            Good fit · S–L · no recorded outreach
          </button>
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs font-semibold text-slate-700">
            Territory
            <select
              aria-label="Prospect territory"
              value={territoryId}
              onChange={(event) => setTerritoryId(event.target.value)}
              className="min-h-10 min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <option value="">All assigned territories</option>
              {territories.map((territory) => (
                <option key={territory.id} value={territory.id}>
                  {territory.name}
                </option>
              ))}
            </select>
          </label>
          <FilterSelect
            labelText="Next action state"
            value={nextAction}
            onChange={(value) => setNextAction(value as typeof nextAction)}
            options={['OVERDUE', 'UPCOMING', 'NONE']}
            empty="Any next action"
            compact
          />
          <button
            type="button"
            onClick={() => void saveView()}
            className="min-h-10 rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700"
          >
            Save current view
          </button>
          {notice ? (
            <span role="status" className="text-xs font-medium text-emerald-700">
              {notice}
            </span>
          ) : null}
        </div>
        {goodFit ? (
          <details className="mt-4 border-t border-slate-200 pt-4">
            <summary className="cursor-pointer text-sm font-semibold text-sky-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500">
              Edit Good fit rules
            </summary>
            <p className="mt-2 max-w-3xl text-xs leading-5 text-slate-600">
              These rules affect this directory view. The assistant keeps the conservative built-in
              defaults. Save the current view after editing to keep your variation.
            </p>
            <fieldset className="mt-4">
              <legend className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Eligible size classes
              </legend>
              <div className="mt-2 flex flex-wrap gap-3">
                {(['XS', 'S', 'M', 'L', 'XL', 'UNKNOWN'] as ProspectSizeClass[]).map(
                  (sizeClass) => (
                    <label
                      key={sizeClass}
                      className="flex items-center gap-2 text-sm text-slate-800"
                    >
                      <input
                        type="checkbox"
                        checked={goodFitRules.sizeClasses.includes(sizeClass)}
                        onChange={(event) =>
                          setGoodFitRules((current) => {
                            const classes = event.target.checked
                              ? [...current.sizeClasses, sizeClass]
                              : current.sizeClasses.filter((item) => item !== sizeClass)
                            return classes.length
                              ? {
                                  ...current,
                                  sizeClasses: classes,
                                  preferredSizeClass: classes.includes(current.preferredSizeClass)
                                    ? current.preferredSizeClass
                                    : classes[0]!,
                                }
                              : current
                          })
                        }
                        className="h-4 w-4 accent-sky-700 focus-visible:ring-2 focus-visible:ring-sky-500"
                      />
                      {sizeClass}
                    </label>
                  ),
                )}
              </div>
            </fieldset>
            <label className="mt-4 block max-w-xs text-xs font-semibold text-slate-700">
              Preferred size in each result page
              <select
                value={goodFitRules.preferredSizeClass}
                onChange={(event) =>
                  setGoodFitRules((current) => ({
                    ...current,
                    preferredSizeClass: event.target.value as ProspectSizeClass,
                  }))
                }
                className="mt-1 block min-h-10 w-full border border-slate-300 bg-white px-2 text-xs font-normal text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                {goodFitRules.sizeClasses.map((sizeClass) => (
                  <option key={sizeClass} value={sizeClass}>
                    {sizeClass}
                  </option>
                ))}
              </select>
            </label>
            <div className="mt-4 grid gap-3 lg:grid-cols-3">
              <label className="text-xs font-semibold text-slate-700">
                Supported categories, one per line
                <textarea
                  value={categoryDraft}
                  onChange={(event) => setCategoryDraft(event.target.value)}
                  rows={6}
                  className="mt-1 block w-full border border-slate-300 bg-white p-2 text-xs font-normal text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Founder priority bucket
                <input
                  value={priorityDraft}
                  onChange={(event) => setPriorityDraft(event.target.value)}
                  className="mt-1 block min-h-10 w-full border border-slate-300 bg-white px-2 text-xs font-normal text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Accepted buyer attainability values, one per line
                <textarea
                  value={buyerDraft}
                  onChange={(event) => setBuyerDraft(event.target.value)}
                  rows={4}
                  className="mt-1 block w-full border border-slate-300 bg-white p-2 text-xs font-normal text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                />
              </label>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {GOOD_FIT_SWITCHES.map(([key, title]) => (
                <label key={key} className="flex items-start gap-2 text-xs text-slate-800">
                  <input
                    type="checkbox"
                    checked={goodFitRules[key]}
                    onChange={(event) =>
                      setGoodFitRules((current) => ({ ...current, [key]: event.target.checked }))
                    }
                    className="mt-0.5 h-4 w-4 accent-sky-700 focus-visible:ring-2 focus-visible:ring-sky-500"
                  />
                  {title}
                </label>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={applyGoodFitTextRules}
                className="min-h-10 border border-sky-700 bg-sky-50 px-3 text-xs font-semibold text-sky-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                Apply text rules
              </button>
              <button
                type="button"
                onClick={resetGoodFitRules}
                className="min-h-10 border border-slate-300 px-3 text-xs font-semibold text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                Restore defaults
              </button>
            </div>
            {goodFitRules.sizeClasses.includes('XL') ||
            goodFitRules.sizeClasses.includes('UNKNOWN') ||
            !goodFitRules.excludeStadiumArena ||
            !goodFitRules.excludeOutboundCorrespondence ? (
              <p
                role="status"
                className="mt-3 border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-xs text-amber-950"
              >
                This custom view relaxes the conservative size or contact rules. Review every result
                individually; UNKNOWN means size is still unverified.
              </p>
            ) : null}
          </details>
        ) : null}
      </section>

      {selected.size && outreachAvailable ? (
        <section className="flex flex-col justify-between gap-3 rounded-2xl border border-sky-200 bg-sky-50 p-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <CheckSquare2 className="h-5 w-5 text-sky-700" />
            <div>
              <p className="text-sm font-bold text-slate-950">
                {selected.size} prospect{selected.size === 1 ? '' : 's'} selected
              </p>
              <p className="text-xs text-slate-600">
                The exact IDs and current filters will be frozen into the campaign.
              </p>
            </div>
          </div>
          <button
            ref={campaignTriggerRef}
            type="button"
            onClick={() => setCampaignOpen(true)}
            className="rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white"
          >
            Create outreach campaign
          </button>
        </section>
      ) : null}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col items-start gap-2 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <input
              aria-label="Select all shown prospects"
              type="checkbox"
              checked={allShownSelected}
              onChange={(event) =>
                setSelected(
                  event.target.checked ? new Set(result?.items.map((item) => item.id)) : new Set(),
                )
              }
              className="h-4 w-4 rounded border-slate-300 text-sky-600"
            />
            <Filter className="h-4 w-4 text-sky-700" aria-hidden="true" />
            <h2 className="font-semibold text-slate-950">Operational queue</h2>
          </div>
          <span className="text-xs font-medium text-slate-500">
            {result?.items.length ?? 0} loaded{result?.nextCursor ? ' · more available' : ''}
          </span>
        </div>
        {loading && !result ? (
          <p className="p-10 text-center text-sm text-slate-500" role="status">
            Loading prospects…
          </p>
        ) : failed ? (
          <div className="p-10 text-center" role="alert">
            <p className="font-semibold text-slate-900">Prospect directory is unavailable</p>
            <p className="mt-1 text-sm text-slate-500">
              Your filters are preserved. Try again in a moment.
            </p>
          </div>
        ) : !result?.items.length ? (
          <div className="p-12 text-center">
            <Building2 className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-3 font-semibold text-slate-900">
              {result?.nextCursor
                ? 'No matches in this scan window'
                : 'No prospects match this view'}
            </p>
            {result?.nextCursor ? (
              <>
                <p className="mt-2 text-sm text-slate-600">
                  More records remain. Continue scanning with these filters.
                </p>
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                  className="mt-3 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50"
                >
                  {loadingMore ? 'Scanning…' : 'Continue scan'}
                </button>
              </>
            ) : null}
          </div>
        ) : (
          <>
            <ul className="divide-y divide-slate-100">
              {result.items.map((item) => (
                <li
                  key={item.id}
                  className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-stretch hover:bg-sky-50/40"
                >
                  <label className="flex items-center justify-center">
                    <span className="sr-only">Select {item.canonicalName}</span>
                    <input
                      type="checkbox"
                      checked={selected.has(item.id)}
                      onChange={(event) =>
                        setSelected((current) => {
                          const next = new Set(current)
                          if (event.target.checked) next.add(item.id)
                          else next.delete(item.id)
                          return next
                        })
                      }
                      className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    />
                  </label>
                  <Link
                    href={`/admin/prospects/${item.id}`}
                    className="grid min-w-0 w-full gap-3 overflow-hidden px-2 py-4 pr-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 xl:grid-cols-[minmax(0,1.4fr)_minmax(10rem,.8fr)_minmax(10rem,.8fr)]"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-950">{item.canonicalName}</p>
                      <p className="mt-1 truncate text-xs text-slate-500">
                        {item.venues[0]?.name ?? 'Organization prospect'} ·{' '}
                        {item.territory?.name ?? 'Unassigned territory'}
                      </p>
                      <div className="mt-2">
                        <ProspectOutreachHistorySummary history={item.outreachHistory} />
                      </div>
                      {goodFit && item.venues[0]?.goodFit ? (
                        <p className="mt-2 text-xs leading-5 text-slate-700">
                          {item.venues[0].goodFit.reason}
                          {item.venues[0].goodFit.unknown
                            ? ` Unknown: ${item.venues[0].goodFit.unknown}`
                            : ''}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full bg-sky-100 px-2.5 py-1 font-semibold text-sky-800">
                        {label(item.opportunity?.stage ?? 'DISCOVERED')}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-1 font-semibold ${item.relationshipTier === 'STRATEGIC' ? 'bg-violet-100 text-violet-800' : item.relationshipTier === 'HIGH_VALUE' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}
                      >
                        {label(item.relationshipTier)}
                      </span>
                      <span className="font-semibold text-slate-500">
                        {item.opportunity?.priority ?? item.priority}
                      </span>
                    </div>
                    <div className="flex min-w-0 items-center gap-2 text-sm text-slate-600">
                      <CalendarClock className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="min-w-0 truncate">
                        {item.opportunity?.nextAction
                          ? `${item.opportunity.nextAction}${item.opportunity.nextActionAt ? ` · ${new Date(item.opportunity.nextActionAt).toLocaleDateString()}` : ''}`
                          : 'No next action set'}
                      </span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
            {result.nextCursor ? (
              <div className="border-t border-slate-100 p-4 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                  className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 disabled:opacity-50"
                >
                  {loadingMore ? 'Loading…' : 'Load 100 more'}
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      {campaignOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="campaign-title"
          aria-describedby="campaign-description"
          className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4"
          onMouseDown={(event) => {
            if (event.currentTarget === event.target) setCampaignOpen(false)
          }}
        >
          <div
            ref={campaignDialogRef}
            className="max-h-[calc(100vh-2rem)] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-4 shadow-2xl sm:p-6"
          >
            <div className="flex min-w-0 flex-col items-start gap-3 sm:flex-row sm:items-center">
              <span className="shrink-0 rounded-xl bg-sky-100 p-2 text-sky-700">
                <Layers3 className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 id="campaign-title" className="break-words text-lg font-bold text-slate-950">
                  Create outreach campaign
                </h2>
                <p id="campaign-description" className="text-sm text-slate-500">
                  Freeze {selected.size} selected prospect{selected.size === 1 ? '' : 's'} into a
                  review queue.
                </p>
              </div>
            </div>
            <label className="mt-5 block text-sm font-semibold text-slate-700">
              Campaign name
              <input
                ref={campaignNameRef}
                value={campaignName}
                onChange={(event) => setCampaignName(event.target.value)}
                className="mt-2 min-h-11 min-w-0 w-full rounded-xl border border-slate-300 px-3 font-normal"
                placeholder="Chicago museums · August"
              />
            </label>
            <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setCampaignOpen(false)}
                className="min-h-11 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold sm:w-auto"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!campaignName.trim()}
                onClick={() => void createCampaign()}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-center text-sm font-semibold text-white disabled:opacity-50 sm:w-auto"
              >
                <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                Create campaign
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function FilterSelect({
  labelText,
  value,
  onChange,
  options,
  empty,
  compact = false,
}: {
  labelText: string
  value: string
  onChange: (value: string) => void
  options: readonly string[]
  empty: string
  compact?: boolean
}) {
  return (
    <label className={compact ? 'w-full sm:w-auto sm:min-w-48' : ''}>
      <span className="sr-only">{labelText}</span>
      <select
        aria-label={labelText}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${compact ? 'min-h-10' : 'min-h-11'} w-full rounded-xl border border-slate-300 bg-white px-3 text-sm`}
      >
        <option value="">{empty}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {label(option)}
          </option>
        ))}
      </select>
    </label>
  )
}
