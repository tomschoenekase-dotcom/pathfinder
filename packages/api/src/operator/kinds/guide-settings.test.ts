/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory database double with loose row shapes */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type OperatorCapability } from '@pathfinder/contracts/operator-mcp'

/**
 * guide.get_settings, guide.propose_settings, guide.propose_reset, guide.inspect_turn and revert,
 * run through the real operator registry, proposal service and canonical save/reset actions against
 * an in-memory database. Every tenant, venue and person here is fictional.
 */

const providers = vi.hoisted(() => ({ available: new Set(['openai', 'anthropic']) }))
vi.mock('../../routers/admin/ai-provider-connections', () => ({
  providerHasExecutionKey: (provider: string) => providers.available.has(provider),
}))

import { resolveOperatorConfig } from '../config'
import { OperatorNotFoundError } from '../grants'
import { createOperatorRegistry } from '../registry'

type Row = Record<string, any>

const TENANT_A = 'tenant_harbor'
const TENANT_B = 'tenant_orchard'
const VENUE_A = 'venue_harbor_museum'
const VENUE_A2 = 'venue_harbor_garden'
const VENUE_B = 'venue_orchard_zoo'
const NOW = new Date('2026-10-26T15:00:00Z')

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      if ('in' in expected) return (expected.in as unknown[]).includes(row[key])
      if ('increment' in expected) return true
    }
    if (expected instanceof Date)
      return row[key] instanceof Date && row[key].getTime() === expected.getTime()
    return row[key] === expected
  })
}

function applyData(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && 'increment' in (value as Row)) {
      row[key] += (value as Row).increment
    } else row[key] = value
  }
}

function project(row: Row | undefined, select?: Row) {
  if (!row) return null
  if (!select) return { ...row }
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]))
}

type World = ReturnType<typeof newWorld>
function newWorld() {
  return {
    proposals: [] as Row[],
    overrides: [] as Row[],
    history: [] as Row[],
    auditLogs: [] as Row[],
    operatorAudits: [] as Row[],
    tenants: new Set([TENANT_A, TENANT_B]),
    venues: [
      { id: VENUE_A, tenantId: TENANT_A, name: 'Harbor Botanic Garden' },
      { id: VENUE_A2, tenantId: TENANT_A, name: 'Harbor History Museum' },
      { id: VENUE_B, tenantId: TENANT_B, name: 'Orchard Zoo' },
    ],
    turns: [] as Row[],
  }
}

function fakeDatabase(world: World, grantRow: Row) {
  const database: Row = {
    $transaction: async (run: (tx: any) => Promise<unknown>) => run(database),
    operatorProposal: {
      findUnique: async ({ where }: Row) =>
        (where.grantId_operationId
          ? world.proposals.find(
              (row) =>
                row.grantId === where.grantId_operationId.grantId &&
                row.operationId === where.grantId_operationId.operationId,
            )
          : world.proposals.find((row) => row.id === where.id)) ?? null,
      findFirst: async ({ where }: Row) =>
        world.proposals.find((row) => matches(row, where)) ?? null,
      create: async ({ data }: Row) => {
        const row = {
          id: randomUUID(),
          status: 'PENDING',
          attempt: 0,
          fenceToken: 0,
          applyClaimedAt: null,
          applyStartedAt: null,
          leaseExpiresAt: null,
          failureCode: null,
          result: null,
          beforeSnapshot: null,
          afterSnapshot: null,
          planId: null,
          planStepIndex: null,
          decidedByUserId: null,
          decidedAt: null,
          appliedAt: null,
          autoApproved: false,
          jobGrantId: null,
          ...data,
        }
        world.proposals.push(row)
        return row
      },
      updateMany: async ({ where, data }: Row) => {
        const hits = world.proposals.filter((row) => matches(row, where))
        hits.forEach((row) => applyData(row, data))
        return { count: hits.length }
      },
    },
    operatorPlan: { findUnique: async () => null },
    operatorPolicyState: { findUnique: async () => null },
    operatorAutonomyPolicy: { findUnique: async () => null },
    operatorAuditEvent: {
      create: async ({ data }: Row) => {
        world.operatorAudits.push(data)
      },
      count: async () => 0,
    },
    operatorGrant: { findUnique: async () => grantRow },
    tenant: {
      findUnique: async ({ where }: Row) => (world.tenants.has(where.id) ? { id: where.id } : null),
      findFirst: async ({ where }: Row) => (world.tenants.has(where.id) ? { id: where.id } : null),
    },
    venue: {
      findFirst: async ({ where, select }: Row) =>
        project(
          world.venues.find((venue) => venue.id === where.id && venue.tenantId === where.tenantId),
          select ?? { id: true },
        ),
    },
    venueBotConfiguration: { findFirst: async () => null },
    tenantFeatureFlag: { findUnique: async () => null },
    liveDataConnector: { count: async () => 0 },
    guestChatTurn: {
      findFirst: async ({ where }: Row) =>
        [...world.turns].reverse().find((row) => matches(row, where)) ?? null,
    },
    aiWorkloadConfigurationOverride: { findFirst: async () => null },
    aiScopedWorkloadConfigurationOverride: {
      findFirst: async ({ where, select }: Row) =>
        project(
          world.overrides.find((row) => matches(row, where)),
          select,
        ),
      create: async ({ data, select }: Row) => {
        if (
          world.overrides.some(
            (row) =>
              row.tenantId === data.tenantId &&
              row.venueScopeKey === data.venueScopeKey &&
              row.workloadId === data.workloadId,
          )
        ) {
          throw Object.assign(new Error('unique'), { code: 'P2002' })
        }
        const row = {
          id: randomUUID(),
          createdAt: NOW,
          updatedAt: NOW,
          ...data,
        }
        world.overrides.push(row)
        return project(row, select)
      },
      updateMany: async ({ where, data }: Row) => {
        const hits = world.overrides.filter((row) => matches(row, where))
        hits.forEach((row) => applyData(row, { ...data, updatedAt: NOW }))
        return { count: hits.length }
      },
    },
    aiScopedWorkloadConfigurationHistory: {
      create: async ({ data }: Row) => {
        world.history.push(data)
        return data
      },
    },
    auditLog: {
      create: async ({ data }: Row) => {
        world.auditLogs.push(data)
        return data
      },
    },
  }
  return database
}

const resolution = resolveOperatorConfig({
  OPERATOR_OAUTH_ENABLED: true,
  OPERATOR_OAUTH_ISSUER: 'https://app.operator.test',
  OPERATOR_OAUTH_PEPPERS: 'k1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  OPERATOR_OAUTH_REDIRECT_ORIGINS: 'https://connector.example.com',
  OPERATOR_OAUTH_ALLOWED_USER_IDS: 'user_owner',
  RAILWAY_ENVIRONMENT: 'staging',
} as never)
if (resolution.status !== 'ready') throw new Error('operator config not ready')
const config = resolution.config

const CAPABILITIES: OperatorCapability[] = ['venues:read', 'venues:propose', 'operator:revert']

/** A grant over tenant A only, unless a test widens it. */
function harness(options: { tenantIds?: string[] } = {}) {
  const world = newWorld()
  const tenantIds = options.tenantIds ?? [TENANT_A]
  const grant = {
    grantId: 'grant_1',
    clientId: 'client_1',
    userId: 'user_owner',
    allTenants: false,
    tenantIds,
    capabilities: CAPABILITIES,
  }
  const database = fakeDatabase(world, {
    id: 'grant_1',
    clientId: 'client_1',
    userId: 'user_owner',
    allTenants: false,
    tenantIds,
    capabilities: CAPABILITIES,
    revokedAt: null,
    expiresAt: new Date('2099-01-01T00:00:00Z'),
    client: { revokedAt: null },
  })
  const registry = createOperatorRegistry()
  const call = (name: string, args: Row) =>
    registry.callTool(name, args, {
      config,
      database: database as never,
      grant,
      now: NOW,
      requestId: randomUUID(),
      venueRead: vi.fn() as never,
    }) as Promise<any>
  return { world, database, registry, call }
}

const venueOverride = (world: World, venueId = VENUE_A) =>
  world.overrides.find((row) => row.venueScopeKey === venueId && row.workloadId === 'guest-chat')

let savedEnv: Record<string, string | undefined>
beforeEach(() => {
  savedEnv = {
    OPERATOR_APPROVAL_MODE: process.env.OPERATOR_APPROVAL_MODE,
    GUEST_CHAT_DEFAULT_MODEL_KEY: process.env.GUEST_CHAT_DEFAULT_MODEL_KEY,
  }
  // The production default: writes apply in the same call.
  delete process.env.OPERATOR_APPROVAL_MODE
  delete process.env.GUEST_CHAT_DEFAULT_MODEL_KEY
  providers.available = new Set(['openai', 'anthropic'])
})
afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const op = () => randomUUID()
const A = { tenantId: TENANT_A, venueId: VENUE_A }

function settingOf(view: any, key: string) {
  return view.settings.find((entry: Row) => entry.key === key)
}

describe('guide.get_settings', () => {
  it('shows every setting with value, source and the choices valid for the model', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { call } = harness()
    const view = await call('guide.get_settings', A)
    expect(view.venueName).toBe('Harbor Botanic Garden')
    expect(view.revision).toBeNull()
    expect(settingOf(view, 'model')).toMatchObject({
      value: 'Luna (guest-chat-luna)',
      source: 'DEPLOYMENT_DEFAULT',
      venueValue: null,
    })
    expect(settingOf(view, 'fast')).toMatchObject({
      value: 'on',
      source: 'MODEL_DEFAULT',
      allowed: ['off', 'on'],
    })
    expect(settingOf(view, 'reasoning')).toMatchObject({
      value: 'high',
      allowed: ['none', 'low', 'medium', 'high'],
    })
    expect(settingOf(view, 'answerDepth')).toMatchObject({
      changeWith: 'venues.propose_bot_configuration',
    })
    expect(settingOf(view, 'webSearch').value).toMatch(/^off/u)
    expect(
      view.modelChoices.find((choice: Row) => choice.modelKey === 'guest-chat-terra-fast'),
    ).toMatchObject({
      reasoningAllowed: ['low', 'medium', 'high'],
      fastAllowed: true,
    })
    expect(view.howToChange.join(' ')).toMatch(/guide.propose_reset/u)
  })

  it('shows the employee assistant and where to change it', async () => {
    const { world, call } = harness()
    expect(settingOf(await call('guide.get_settings', A), 'employeeAssistant')).toMatchObject({
      value: 'off',
      source: 'NOT_CONFIGURED',
      changeWith: 'venues.propose_second_layer',
    })
    Object.assign(world.venues[0]!, { secondLayerEnabled: true, secondLayerLabel: 'Crew' })
    expect(settingOf(await call('guide.get_settings', A), 'employeeAssistant')).toMatchObject({
      value: 'on, shown as "Crew"',
      source: 'VENUE',
    })
  })

  it('never reads a venue outside the grant', async () => {
    const { call } = harness()
    await expect(
      call('guide.get_settings', { tenantId: TENANT_A, venueId: VENUE_B }),
    ).rejects.toBeInstanceOf(OperatorNotFoundError)
  })
})

describe('guide.propose_settings', () => {
  it('changes model, Fast and reasoning in one revision and shows the venue as the source', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { world, call } = harness()
    const applied = await call('guide.propose_settings', {
      ...A,
      model: 'guest-chat-sol',
      fast: true,
      reasoning: 'medium',
      operationId: op(),
    })
    expect(applied.status).toBe('APPLIED')
    expect(applied.result).toMatchObject({
      changed: true,
      revision: 1,
      effective: { modelKey: 'guest-chat-sol', serviceTier: 'fast', reasoningEffort: 'medium' },
    })
    expect(world.history).toHaveLength(1)
    expect(world.history[0]).toMatchObject({ actorId: expect.any(String), revision: 1 })
    const view = await call('guide.get_settings', A)
    expect(settingOf(view, 'fast')).toMatchObject({
      value: 'on',
      source: 'VENUE',
      venueValue: 'on',
    })
    expect(settingOf(view, 'reasoning')).toMatchObject({ value: 'medium', source: 'VENUE' })
    // The other venue of the same client is untouched.
    const other = await call('guide.get_settings', { tenantId: TENANT_A, venueId: VENUE_A2 })
    expect(settingOf(other, 'model').value).toBe('Luna (guest-chat-luna)')
  })

  it('refuses an unsupported combination before saving anything', async () => {
    const { world, call } = harness()
    await expect(
      call('guide.propose_settings', {
        ...A,
        model: 'guest-chat-terra-fast',
        reasoning: 'none',
        operationId: op(),
      }),
    ).rejects.toThrow(/Terra does not support none reasoning; choose low, medium, high/u)
    expect(world.overrides).toHaveLength(0)
    expect(world.proposals).toHaveLength(0)
  })

  it('refuses switching model when a stored venue value does not fit the new model', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { call } = harness()
    await call('guide.propose_settings', { ...A, reasoning: 'none', operationId: op() })
    await expect(
      call('guide.propose_settings', { ...A, model: 'guest-chat-terra-fast', operationId: op() }),
    ).rejects.toThrow(/Terra/u)
  })

  it('refuses a stale expectedRevision', async () => {
    const { call } = harness()
    await call('guide.propose_settings', { ...A, model: 'guest-chat-luna', operationId: op() })
    const stale = await call('guide.propose_settings', {
      ...A,
      fast: false,
      expectedRevision: null,
      operationId: op(),
    })
    expect(stale.status).toBe('STALE')
  })

  it('reverts to exactly the previous venue values', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { world, call } = harness()
    await call('guide.propose_settings', { ...A, model: 'guest-chat-luna', operationId: op() })
    const change = await call('guide.propose_settings', {
      ...A,
      model: 'guest-chat-terra-fast',
      fast: false,
      operationId: op(),
    })
    const reverted = await call('operator.propose_revert', {
      proposalId: change.proposalId,
      operationId: op(),
    })
    expect(reverted.status).toBe('APPLIED')
    const row = venueOverride(world)!
    expect(row).toMatchObject({
      primaryModelKey: 'guest-chat-luna',
      serviceTierSet: false,
      revision: 3,
    })
  })
})

describe('guide settings layers', () => {
  it('a client default applies to every venue of that client and shows its source', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { world, call } = harness()
    const applied = await call('guide.propose_settings', {
      ...A,
      scope: 'client',
      fast: false,
      operationId: op(),
    })
    expect(applied.result).toMatchObject({
      scope: 'client',
      appliesTo: 'every venue of this client',
    })
    expect(world.overrides[0]).toMatchObject({
      venueScopeKey: '__client__',
      serviceTier: 'standard',
    })
    for (const venueId of [VENUE_A, VENUE_A2]) {
      const view = await call('guide.get_settings', { tenantId: TENANT_A, venueId })
      expect(settingOf(view, 'fast')).toMatchObject({
        value: 'off',
        source: 'CLIENT_DEFAULT',
        clientValue: 'off',
        venueValue: null,
      })
      expect(view.layers.client).toBe(1)
    }
    // A venue setting wins over the client default, and resetting it inherits the client again.
    await call('guide.propose_settings', { ...A, fast: true, operationId: op() })
    expect(settingOf(await call('guide.get_settings', A), 'fast')).toMatchObject({
      value: 'on',
      source: 'VENUE',
    })
    await call('guide.propose_reset', { ...A, settings: ['fast'], operationId: op() })
    expect(settingOf(await call('guide.get_settings', A), 'fast')).toMatchObject({
      value: 'off',
      source: 'CLIENT_DEFAULT',
    })
  })

  it('a Torchiko-wide default needs an all-tenant grant', async () => {
    const { world, call } = harness()
    await expect(
      call('guide.propose_settings', { ...A, scope: 'all_venues', fast: false, operationId: op() }),
    ).rejects.toThrow(/Capability not granted/u)
    expect(world.overrides).toHaveLength(0)
  })

  it('reverting a client default restores the previous client values', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { world, call } = harness()
    const change = await call('guide.propose_settings', {
      ...A,
      scope: 'client',
      reasoning: 'low',
      operationId: op(),
    })
    const reverted = await call('operator.propose_revert', {
      proposalId: change.proposalId,
      operationId: op(),
    })
    expect(reverted.status).toBe('APPLIED')
    expect(world.overrides[0]).toMatchObject({ venueScopeKey: '__client__', isTombstone: true })
  })
})

describe('guide.propose_reset', () => {
  it('makes one setting inherit again and keeps the others', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { call } = harness()
    await call('guide.propose_settings', {
      ...A,
      model: 'guest-chat-sol',
      fast: true,
      operationId: op(),
    })
    const reset = await call('guide.propose_reset', { ...A, settings: ['fast'], operationId: op() })
    expect(reset.result).toMatchObject({
      changed: true,
      effective: { modelKey: 'guest-chat-sol', serviceTier: 'standard' },
    })
    const view = await call('guide.get_settings', A)
    expect(settingOf(view, 'fast')).toMatchObject({ value: 'off', venueValue: null })
  })

  it('resetting everything removes the venue row and the venue follows its defaults', async () => {
    process.env.GUEST_CHAT_DEFAULT_MODEL_KEY = 'guest-chat-luna'
    const { world, call } = harness()
    await call('guide.propose_settings', { ...A, model: 'guest-chat-sol', operationId: op() })
    await call('guide.propose_reset', { ...A, settings: ['model'], operationId: op() })
    expect(venueOverride(world)).toMatchObject({ isTombstone: true })
    const view = await call('guide.get_settings', A)
    expect(settingOf(view, 'model')).toMatchObject({ source: 'DEPLOYMENT_DEFAULT' })
  })

  it('changes nothing for settings the venue does not set', async () => {
    const { world, call } = harness()
    const reset = await call('guide.propose_reset', {
      ...A,
      settings: ['reasoning'],
      operationId: op(),
    })
    expect(reset.result).toMatchObject({ changed: false })
    expect(world.overrides).toHaveLength(0)
  })
})

describe('guide.inspect_turn', () => {
  const runtime = {
    version: 'guest-turn-runtime-v1',
    modelKey: 'guest-chat-luna',
    provider: 'openai',
    model: 'gpt-6-luna',
    fallbackUsed: false,
    requestedServiceTier: 'fast',
    requestedReasoningEffort: 'high',
    settingsRevision: 'ai-workload-config-v1',
    tools: [{ kind: 'general_web', outcome: 'used', provider: 'openai' }],
    sourceIds: ['knowledge:k1', 'place:p1'],
  }
  const turn = (id: string, metadata: unknown) => ({
    id,
    tenantId: TENANT_A,
    venueId: VENUE_A,
    sessionId: 'session_1',
    turnSequence: 1,
    status: 'COMPLETE',
    updatedAt: NOW,
    fallbackCode: null,
    replayMetadata: metadata,
  })

  it('confirms Fast only when the provider reported it', async () => {
    const { world, call } = harness()
    world.turns.push(
      turn('t1', {
        places: [],
        citations: [],
        runtime: { ...runtime, providerServiceTier: 'fast' },
      }),
    )
    const view = await call('guide.inspect_turn', A)
    expect(view).toMatchObject({
      state: 'recorded',
      runtime: {
        model: 'gpt-6-luna',
        fastConfirmed: 'confirmed',
        providerTier: 'fast',
        sources: ['knowledge:k1', 'place:p1'],
      },
    })
    expect(view.runtime.tools).toEqual(['general_web: used (openai)'])
    expect(view.runtime.matchesCurrentSettings).toBe(false)
    expect(view.note).toMatch(/earlier settings/u)
  })

  it('says the answer used the current settings when fingerprints match', async () => {
    const { world, call } = harness()
    const settings = await call('guide.get_settings', A)
    world.turns.push(
      turn('t4', {
        places: [],
        citations: [],
        runtime: {
          ...runtime,
          providerServiceTier: 'fast',
          settingsRevision: settings.settingsFingerprint,
        },
      }),
    )
    const view = await call('guide.inspect_turn', A)
    expect(view.runtime.matchesCurrentSettings).toBe(true)
    expect(view.note).toMatch(/current settings/u)
  })

  it('says not confirmed when the provider reported no tier', async () => {
    const { world, call } = harness()
    world.turns.push(
      turn('t2', { places: [], citations: [], runtime: { ...runtime, providerServiceTier: null } }),
    )
    const view = await call('guide.inspect_turn', A)
    expect(view.runtime).toMatchObject({
      fastConfirmed: 'not_confirmed',
      providerTier: 'not reported by provider',
    })
    expect(view.note).toMatch(/not confirmed/u)
  })

  it('reports older turns as not recorded instead of guessing', async () => {
    const { world, call } = harness()
    world.turns.push(turn('t3', { places: [], citations: [] }))
    expect(await call('guide.inspect_turn', A)).toMatchObject({
      state: 'not_recorded',
      runtime: null,
    })
  })

  it('reports no turn when the venue has none', async () => {
    const { call } = harness()
    expect(await call('guide.inspect_turn', A)).toMatchObject({ state: 'no_turn' })
  })
})
