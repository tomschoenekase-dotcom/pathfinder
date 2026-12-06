import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  OPERATOR_ALWAYS_ASK_TOOLS,
  OPERATOR_CONTROL_TOOL_NAMES,
  OPERATOR_MCP_INPUTS,
  OPERATOR_MCP_OUTPUTS,
  OPERATOR_MCP_TOOLS,
  OPERATOR_PLAN_STEP_TOOLS,
  OPERATOR_READ_TOOL_NAMES,
  OPERATOR_WRITE_TOOL_NAMES,
  OperatorCapability,
  OperatorWriteResult,
  UntrustedText,
  getOperatorToolDefinition,
  type OperatorToolName,
} from './operator-mcp'

it('fits the full declared tool catalog in context while rejecting an oversized result', () => {
  const context = {
    serverTime: '2026-10-02T12:00:00.000Z',
    catalogVersion: 'test',
    manualVersion: 'test',
    releaseRevision: 'test',
    grant: {
      grantId: 'grant-test',
      allTenants: false,
      tenantCount: 0,
      tenantIds: [],
      capabilities: ['operator:read'],
    },
    scopeNotes: [],
    tools: OPERATOR_MCP_TOOLS.map((tool) => ({
      name: tool.name,
      effect: tool.effect,
      scope: tool.scope,
      capability: tool.capability,
      implemented: true,
      authorized: false,
      approvalMode: null,
      lastSuccessAt: null,
      providerConnected: null,
      workerAvailable: null,
    })),
  }
  const schema = OPERATOR_MCP_OUTPUTS['operator.get_context']
  expect(schema.safeParse(context).success).toBe(true)
  expect(
    schema.safeParse({ ...context, tools: [...context.tools, context.tools[0]] }).success,
  ).toBe(false)
})

const EXPECTED_TOOLS = [
  'crm.search_organizations',
  'crm.get_outreach_history',
  'crm.propose_outreach_history_review',
  'crm.propose_outreach_history_retract',
  'crm.propose_record_update',
  'crm.get_organization',
  'crm.list_candidates',
  'crm.get_contact_history',
  'crm.check_can_contact',
  'engagement.list_questions',
  'engagement.propose_question_create',
  'engagement.propose_question_update',
  'venues.get_ai_workload_configuration',
  'venues.get_distribution',
  'venues.get_bot_configuration',
  'venues.list_personality_profiles',
  'venues.list',
  'venues.list_operational_updates',
  'venues.get_visitor_summary',
  'venues.get_readiness',
  'venues.list_sessions',
  'venues.get_answer_evidence',
  'venues.list_sources',
  'venues.list_source_connections',
  'venues.get_source_connection',
  'venues.get_source',
  'venues.list_content',
  'venues.get_content',
  'venues.preview_content_changeset',
  'venues.check_package',
  'venues.preview_guest_evidence',
  'venues.list_releases',
  'venues.get_release',
  'venues.get_effective_guest_version',
  'venues.get_release_preflight',
  'venues.get_preview_link',
  'venues.get_guest_link',
  'venues.get_guest_model',
  'guide.get_settings',
  'guide.inspect_turn',
  'guide.get_speed',
  'appearance.get',
  'support.list',
  'operator.get_manual',
  'operator.get_proposal',
  'operator.list_proposals',
  'operator.get_autonomy',
  'operator.get_context',
  'operator.get_operation',
  'operator.get_attention',
  'operator.list_plans',
  'customers.list',
  'crm.list_campaigns',
  'crm.list_campaign_members',
  'crm.resolve_account',
  'crm.get_account_context',
  'crm.get_outreach_context',
  'crm.list_contacts',
  'crm.list_notes',
  'crm.get_note',
  'crm.list_duplicates',
  'crm.list_imports',
  'crm.get_import',
  'crm.get_import_field',
  'crm.preview_organization_merge',
  'crm.get_campaign',
  'crm.list_drafts',
  'crm.get_outreach_batch',
  'support.get_request',
  'customers.get_onboarding',
  'customers.list_blocking_questions',
  'customers.get_blocking_question',
  'support.list_messages',
  'support.list_replies',
  'crm.list_mailboxes',
  'crm.get_mail_reconciliation',
  'crm.request_mail_reconciliation',
  'crm.list_mail_threads',
  'crm.list_mail_messages',
  'crm.list_mail_receipts',
  'crm.list_mail_quarantine',
  'crm.list_mail_webhook_receipts',
  'crm.list_activity_receipts',
  'company.list_context',
  'reports.list',
  'reports.get_status',
  'reports.get',
  'reports.reconcile_generating',
  'billing.get_status',
  'billing.list_invoices',
  'routines.list',
  'routines.get_run_status',
  'access.list_memberships',
  'offboarding.list_plans',
  'offboarding.list_targets',
  'offboarding.list_evidence',
  'offboarding.list_artifacts',
  'operator.cancel_operation',
  'operator.recover_operation',
  'operator.request_decision',
  'crm.propose_campaign_membership',
  'crm.propose_contact_create',
  'crm.propose_contact_update',
  'crm.propose_contact_archive',
  'crm.propose_followup_update',
  'crm.propose_note',
  'crm.propose_account_archive',
  'crm.propose_account_update',
  'crm.propose_contact_address_change',
  'crm.propose_prospect_create',
  'crm.propose_import_commit',
  'crm.stage_csv_import',
  'crm.resume_import',
  'crm.propose_duplicate_resolution',
  'crm.propose_organization_merge',
  'crm.propose_campaign_create',
  'crm.propose_draft_review',
  'crm.propose_batch_stage',
  'crm.propose_batch_approve',
  'crm.propose_batch_release',
  'support.propose_internal_note',
  'support.propose_information_request',
  'support.propose_completion',
  'support.propose_create_request',
  'support.propose_client_reply',
  'customers.propose_onboarding_questions',
  'reports.propose_generate',
  'reports.propose_publish',
  'reports.propose_configuration',
  'routines.propose_create',
  'routines.propose_update',
  'routines.propose_enable',
  'routines.propose_disable',
  'crm.propose_outreach_draft',
  'crm.propose_stage_change',
  'crm.log_outreach_sent',
  'venues.propose_create',
  'venues.propose_source',
  'venues.propose_source_connection',
  'venues.propose_knowledge',
  'venues.propose_ai_workload_configuration',
  'venues.propose_ai_workload_reset',
  'venues.propose_distribution_change',
  'venues.propose_bot_configuration',
  'venues.propose_personality_profile_create',
  'venues.propose_personality_profile_update',
  'venues.propose_update',
  'venues.propose_package_import',
  'venues.propose_content_changeset',
  'venues.propose_publish',
  'venues.propose_guest_model',
  'venues.propose_guest_model_reset',
  'guide.propose_settings',
  'guide.propose_reset',
  'venues.get_recommendations',
  'venues.propose_recommendation_policy',
  'venues.propose_catalog_priority',
  'venues.propose_catalog_item',
  'venues.get_catalog_item',
  'venues.get_live_data',
  'venues.propose_live_data',
  'venues.get_second_layer',
  'venues.list_audit_trail',
  'venues.propose_second_layer',
  'venues.propose_operational_update',
  'venues.propose_operational_update_schedule',
  'venues.propose_operational_update_end',
  'appearance.propose_update',
  'appearance.propose_guest_actions',
  'customers.propose_invite',
  'customers.propose_create',
  'offboarding.propose_execution',
  'support.propose_triage',
  'operator.propose_plan',
  'operator.propose_revert',
]

const FORBIDDEN = /send|charge|delete|autonomy|approved/iu
const OPERATION_ID = '3f2b8a52-6c1e-4f5e-9d8a-1b2c3d4e5f60'
const TS = '2026-09-30T12:00:00.000Z'

/** Every property key in an input/output JSON schema, recursively. Free-form maps add none. */
function schemaKeys(schema: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) {
    schema.forEach((item) => schemaKeys(item, into))
  } else if (schema && typeof schema === 'object') {
    const record = schema as Record<string, unknown>
    const properties = record.properties
    if (properties && typeof properties === 'object') {
      for (const [key, value] of Object.entries(properties)) {
        into.add(key)
        schemaKeys(value, into)
      }
    }
    for (const [key, value] of Object.entries(record)) {
      if (key !== 'properties') schemaKeys(value, into)
    }
  }
  return into
}

function unwrap(schema: z.ZodTypeAny): z.ZodTypeAny {
  return schema
}

describe('operator MCP catalog', () => {
  it('exposes exactly the expected tool names, once each', () => {
    const names = OPERATOR_MCP_TOOLS.map((tool) => tool.name)
    expect([...names].sort()).toEqual([...EXPECTED_TOOLS].sort())
    expect(new Set(names).size).toBe(names.length)
    expect(
      [
        ...OPERATOR_READ_TOOL_NAMES,
        ...OPERATOR_WRITE_TOOL_NAMES,
        ...OPERATOR_CONTROL_TOOL_NAMES,
      ].sort(),
    ).toEqual([...EXPECTED_TOOLS].sort())
    expect(Object.keys(OPERATOR_MCP_INPUTS).sort()).toEqual([...EXPECTED_TOOLS].sort())
    expect(Object.keys(OPERATOR_MCP_OUTPUTS).sort()).toEqual([...EXPECTED_TOOLS].sort())
  })

  it('has no forbidden write tool name and no forbidden schema property key', () => {
    for (const name of OPERATOR_WRITE_TOOL_NAMES) expect(name).not.toMatch(FORBIDDEN)
    // The only tool name allowed to mention autonomy is the read-only view.
    const autonomyNames = OPERATOR_MCP_TOOLS.filter((tool) => /autonomy/iu.test(tool.name))
    expect(autonomyNames.map((tool) => [tool.name, tool.effect])).toEqual([
      ['operator.get_autonomy', 'read'],
    ])
    for (const tool of OPERATOR_MCP_TOOLS) {
      for (const key of schemaKeys(tool.inputSchema))
        expect(key, `${tool.name} input`).not.toMatch(FORBIDDEN)
      for (const key of schemaKeys(tool.outputSchema))
        expect(key, `${tool.name} output`).not.toMatch(FORBIDDEN)
    }
  })

  it('classifies effects, annotations, capabilities and scopes', () => {
    for (const tool of OPERATOR_MCP_TOOLS) {
      const isRead = (OPERATOR_READ_TOOL_NAMES as readonly string[]).includes(tool.name)
      const isControl = (OPERATOR_CONTROL_TOOL_NAMES as readonly string[]).includes(tool.name)
      expect(tool.effect).toBe(isRead ? 'read' : isControl ? 'control' : 'proposal')
      expect(tool.annotations.readOnlyHint).toBe(isRead)
      expect(tool.annotations.destructiveHint).toBe(false)
      // Only the tools that download a user's attachment reach outside the deployment.
      expect(tool.annotations.openWorldHint).toBe(
        ['crm.stage_csv_import', 'venues.check_package', 'venues.propose_package_import'].includes(
          tool.name,
        ),
      )
      expect(OperatorCapability.safeParse(tool.capability).success).toBe(true)
      expect(['platform', 'tenant', 'venue']).toContain(tool.scope)
      expect(Boolean(tool.proposalKind)).toBe(!isRead && !isControl)
      if (isRead) expect(tool.capability).toMatch(/:read$/u)
    }
    const kinds = OPERATOR_MCP_TOOLS.flatMap((tool) =>
      tool.proposalKind ? [tool.proposalKind] : [],
    )
    expect(new Set(kinds).size).toBe(kinds.length)
  })

  it('agrees on required keys between every JSON input schema and its zod schema', () => {
    for (const tool of OPERATOR_MCP_TOOLS) {
      const json = tool.inputSchema as { required: string[]; properties: Record<string, unknown> }
      const zodSchema = OPERATOR_MCP_INPUTS[tool.name]
      const shape = (unwrap(zodSchema) as z.ZodObject).shape as Record<string, z.ZodTypeAny>
      expect(Object.keys(json.properties).sort(), `${tool.name} keys`).toEqual(
        Object.keys(shape).sort(),
      )

      // Independent behavioural check: parsing {} must complain about exactly the required keys.
      const result = zodSchema.safeParse({})
      const missing = result.success
        ? []
        : result.error.issues
            .filter(
              (issue) =>
                (issue.code === 'invalid_type' || issue.code === 'invalid_value') &&
                issue.path.length === 1,
            )
            .map((issue) => String(issue.path[0]))
      expect([...missing].sort(), `${tool.name} required`).toEqual([...json.required].sort())
    }
  })

  it('agrees on required keys for every output schema too', () => {
    for (const tool of OPERATOR_MCP_TOOLS) {
      const json = tool.outputSchema as { required: string[] }
      const result = OPERATOR_MCP_OUTPUTS[tool.name].safeParse({})
      const missing = result.success
        ? []
        : result.error.issues.filter((i) => i.path.length === 1).map((i) => String(i.path[0]))
      expect([...missing].sort(), `${tool.name} output required`).toEqual([...json.required].sort())
    }
  })

  it('requires an operationId uuid on every write and on no read', () => {
    for (const tool of OPERATOR_MCP_TOOLS) {
      const json = tool.inputSchema as { required: string[] }
      // CSV staging is the one control that starts a durable operation of its own.
      expect(json.required.includes('operationId')).toBe(
        tool.effect === 'proposal' || tool.name === 'crm.stage_csv_import',
      )
    }
    expect(
      OPERATOR_MCP_INPUTS['crm.propose_campaign_membership'].safeParse({
        organizationId: 'o1',
        campaignId: 'c1',
        operationId: 'not-a-uuid',
      }).success,
    ).toBe(false)
  })

  it('returns the write result shape from every write tool', () => {
    for (const name of OPERATOR_WRITE_TOOL_NAMES) {
      expect(OPERATOR_MCP_OUTPUTS[name]).toBe(OperatorWriteResult)
    }
    const hash = 'a'.repeat(64)
    expect(
      OperatorWriteResult.safeParse({ proposalId: 'p1', status: 'PENDING', argsHash: hash })
        .success,
    ).toBe(true)
    expect(
      OperatorWriteResult.safeParse({ proposalId: 'p1', status: 'SENT', argsHash: hash }).success,
    ).toBe(false)
    expect(
      OperatorWriteResult.safeParse({ proposalId: 'p1', status: 'PENDING', argsHash: 'short' })
        .success,
    ).toBe(false)
  })

  it('marks retrieved text as untrusted', () => {
    expect(UntrustedText.safeParse({ untrusted: true, text: 'x', truncated: false }).success).toBe(
      true,
    )
    expect(UntrustedText.safeParse({ untrusted: false, text: 'x', truncated: false }).success).toBe(
      false,
    )
    expect(UntrustedText.safeParse({ text: 'x', truncated: false }).success).toBe(false)
  })

  it('lists the always-ask tools as write tools', () => {
    for (const name of OPERATOR_ALWAYS_ASK_TOOLS) {
      expect((OPERATOR_WRITE_TOOL_NAMES as readonly string[]).includes(name)).toBe(true)
    }
    expect([...OPERATOR_ALWAYS_ASK_TOOLS]).toEqual([
      'customers.propose_invite',
      'customers.propose_create',
      'offboarding.propose_execution',
      'operator.propose_revert',
      'crm.propose_account_archive',
      'crm.propose_duplicate_resolution',
      'crm.propose_organization_merge',
      'crm.propose_contact_address_change',
      'crm.propose_draft_review',
      'crm.propose_batch_stage',
      'crm.propose_batch_approve',
      'crm.propose_batch_release',
      'support.propose_information_request',
      'support.propose_completion',
      'customers.propose_onboarding_questions',
      'reports.propose_generate',
      'reports.propose_publish',
      'reports.propose_configuration',
      'venues.propose_second_layer',
      'routines.propose_enable',
      'support.propose_create_request',
      'support.propose_client_reply',
      'venues.propose_source',
      'venues.propose_source_connection',
      'venues.propose_content_changeset',
    ])
  })

  it('looks tools up by name', () => {
    expect(getOperatorToolDefinition('appearance.get')?.scope).toBe('venue')
    expect(getOperatorToolDefinition('crm.send_email')).toBeUndefined()
  })
})

describe('operator MCP inputs', () => {
  it('rejects unknown keys on every tool', () => {
    for (const name of Object.keys(OPERATOR_MCP_INPUTS) as OperatorToolName[]) {
      const result = OPERATOR_MCP_INPUTS[name].safeParse({ unexpectedKey: 1 })
      expect(result.success).toBe(false)
    }
    expect(OPERATOR_MCP_INPUTS['operator.get_manual'].safeParse({ extra: true }).success).toBe(
      false,
    )
    expect(OPERATOR_MCP_INPUTS['operator.get_manual'].safeParse({}).success).toBe(true)
  })

  it('bounds page limits at 25 and defaults to 25', () => {
    const schema = OPERATOR_MCP_INPUTS['crm.search_organizations']
    expect(schema.parse({ query: 'museum' }).limit).toBe(25)
    expect(schema.safeParse({ query: 'museum', limit: 26 }).success).toBe(false)
    expect(schema.safeParse({ query: 'museum', limit: 0 }).success).toBe(false)
    expect(OPERATOR_MCP_INPUTS['crm.list_candidates'].safeParse({ limit: 26 }).success).toBe(false)
    expect(
      OPERATOR_MCP_INPUTS['crm.list_candidates'].safeParse({ uncontacted: true }).success,
    ).toBe(true)
  })

  it('bounds draft, venue and source fields', () => {
    const draft = { campaignMemberId: 'm1', operationId: OPERATION_ID }
    const schema = OPERATOR_MCP_INPUTS['crm.propose_outreach_draft']
    expect(
      schema.safeParse({ ...draft, subject: 's'.repeat(200), textBody: 'b'.repeat(8000) }).success,
    ).toBe(true)
    expect(schema.safeParse({ ...draft, subject: 's'.repeat(201), textBody: 'b' }).success).toBe(
      false,
    )
    expect(schema.safeParse({ ...draft, subject: 's', textBody: 'b'.repeat(8001) }).success).toBe(
      false,
    )

    const create = OPERATOR_MCP_INPUTS['venues.propose_create']
    expect(
      create.safeParse({ tenantId: 't', name: 'n'.repeat(121), operationId: OPERATION_ID }).success,
    ).toBe(false)
    expect(
      create.safeParse({ tenantId: 't', name: 'Example Venue', operationId: OPERATION_ID }).success,
    ).toBe(true)

    const source = OPERATOR_MCP_INPUTS['venues.propose_source']
    const base = { tenantId: 't', venueId: 'v', operationId: OPERATION_ID }
    expect(source.safeParse({ ...base, url: 'https://example.com/a' }).success).toBe(true)
    expect(source.safeParse({ ...base, url: 'http://example.com/a' }).success).toBe(false)
    expect(source.safeParse({ ...base, url: 'javascript:alert(1)' }).success).toBe(false)

    const knowledge = OPERATOR_MCP_INPUTS['venues.propose_knowledge']
    const entry = { title: 'Hours', body: 'Open daily' }
    expect(knowledge.safeParse({ ...base, entries: Array(50).fill(entry) }).success).toBe(true)
    expect(knowledge.safeParse({ ...base, entries: Array(51).fill(entry) }).success).toBe(false)
  })

  it('bounds venue setting changes and package imports', () => {
    const update = OPERATOR_MCP_INPUTS['venues.propose_update']
    const base = { tenantId: 't', venueId: 'v', operationId: OPERATION_ID }
    expect(update.safeParse(base).success).toBe(false)
    expect(update.safeParse({ ...base, expectedUpdatedAt: TS }).success).toBe(false)
    expect(update.safeParse({ ...base, greeting: 'Welcome in!' }).success).toBe(true)
    expect(
      update.safeParse({ ...base, chatBannerUrl: 'https://cdn.example.com/hall.jpg' }).success,
    ).toBe(true)
    expect(
      update.safeParse({ ...base, chatBannerUrl: 'http://cdn.example.com/a.jpg' }).success,
    ).toBe(false)
    expect(update.safeParse({ ...base, surprise: true }).success).toBe(false)
    expect(update.safeParse({ ...base, guideMode: 'non_location' }).success).toBe(true)
    expect(update.safeParse({ ...base, guideMode: 'indoor' }).success).toBe(false)
    const pkg = OPERATOR_MCP_INPUTS['venues.propose_package_import']
    expect(pkg.safeParse({ ...base, payload: { schemaVersion: 1, places: [] } }).success).toBe(true)
    expect(pkg.safeParse(base).success).toBe(false)
    expect(getOperatorToolDefinition('venues.propose_package_import')?.proposalKind).toBe(
      'venues.package-import',
    )
    expect(getOperatorToolDefinition('venues.propose_update')?.proposalKind).toBe('venues.update')
  })

  it('validates proposed guest actions like the dashboard does', () => {
    const schema = OPERATOR_MCP_INPUTS['appearance.propose_guest_actions']
    const base = {
      tenantId: 'tenant-1',
      venueId: 'venue-1',
      operationId: '11111111-1111-4111-8111-111111111111',
      expectedUpdatedAt: '2026-10-04T12:00:00.000Z',
    }
    const action = {
      id: 'season-pass',
      label: 'Buy a season pass',
      url: 'https://tickets.example.com/pass?promo=FALL',
      actionType: 'BUY_PASS',
    }
    expect(schema.safeParse(base).success).toBe(false)
    expect(schema.safeParse({ ...base, actionButtons: true }).success).toBe(true)
    expect(schema.safeParse({ ...base, guestActions: [action] }).success).toBe(true)
    expect(
      schema.safeParse({
        ...base,
        guestActions: [{ ...action, url: 'http://tickets.example.com' }],
      }).success,
    ).toBe(false)
    expect(getOperatorToolDefinition('appearance.propose_guest_actions')?.proposalKind).toBe(
      'appearance.guest-actions',
    )
  })

  it('reuses the appearance update rules', () => {
    const schema = OPERATOR_MCP_INPUTS['appearance.propose_update']
    const base = { tenantId: 't', venueId: 'v', operationId: OPERATION_ID, expectedUpdatedAt: TS }
    expect(schema.safeParse(base).success).toBe(false)
    expect(schema.safeParse({ ...base, chatTheme: 'forest' }).success).toBe(true)
    expect(schema.safeParse({ ...base, chatTheme: 'neon' }).success).toBe(false)
    expect(schema.safeParse({ ...base, chatAccentColor: '#12ab34' }).success).toBe(true)
    expect(schema.safeParse({ ...base, chatAccentColor: 'red' }).success).toBe(false)
    expect(schema.safeParse({ ...base, clientId: 'c', chatTheme: 'forest' }).success).toBe(false)
  })

  it('accepts a valid plan and enforces step rules', () => {
    const schema = OPERATOR_MCP_INPUTS['operator.propose_plan']
    const plan = (steps: unknown[]) => ({
      title: 'Set up a client',
      operationId: OPERATION_ID,
      steps,
    })
    const create = { tool: 'venues.propose_create', arguments: { tenantId: 't', name: 'Example' } }
    const source = {
      tool: 'venues.propose_source',
      arguments: { venueId: '{{steps.0.result.venueId}}', url: 'https://example.com' },
      dependsOn: [0],
    }
    expect(schema.safeParse(plan([create, source])).success).toBe(true)
    expect(schema.safeParse(plan([])).success).toBe(false)
    expect(schema.safeParse(plan(Array(13).fill(create))).success).toBe(false)
    expect(schema.safeParse(plan(Array(12).fill(create))).success).toBe(true)
    // dependsOn must point at an earlier step
    expect(schema.safeParse(plan([{ ...create, dependsOn: [0] }])).success).toBe(false)
    expect(schema.safeParse(plan([create, { ...source, dependsOn: [1] }])).success).toBe(false)
    expect(schema.safeParse(plan([create, { ...source, dependsOn: [0, 0] }])).success).toBe(false)
    expect(schema.safeParse(plan([create, { ...source, dependsOn: [2] }])).success).toBe(false)
    // no nested plans, reverts, or unknown tools
    for (const tool of [
      'operator.propose_plan',
      'operator.propose_revert',
      'crm.send_email',
      'venues.list',
    ]) {
      expect(schema.safeParse(plan([{ tool, arguments: {} }])).success, tool).toBe(false)
    }
    expect(OPERATOR_PLAN_STEP_TOOLS).toHaveLength(OPERATOR_WRITE_TOOL_NAMES.length - 2)
  })

  it('validates log_outreach_sent and stage change inputs', () => {
    const log = OPERATOR_MCP_INPUTS['crm.log_outreach_sent']
    const base = {
      organizationId: 'o',
      contactId: 'c',
      gmailMessageId: 'g1',
      operationId: OPERATION_ID,
    }
    expect(log.safeParse({ ...base, sentAt: TS }).success).toBe(true)
    expect(log.safeParse({ ...base, sentAt: 'yesterday' }).success).toBe(false)
    const stage = OPERATOR_MCP_INPUTS['crm.propose_stage_change']
    expect(
      stage.safeParse({
        organizationId: 'o',
        expectedVersion: 1,
        stage: 'WON',
        operationId: OPERATION_ID,
      }).success,
    ).toBe(true)
    expect(
      stage.safeParse({
        organizationId: 'o',
        expectedVersion: 0,
        stage: 'WON',
        operationId: OPERATION_ID,
      }).success,
    ).toBe(false)
    expect(
      stage.safeParse({
        organizationId: 'o',
        expectedVersion: 1,
        stage: 'SENT',
        operationId: OPERATION_ID,
      }).success,
    ).toBe(false)
  })

  it('normalizes emails for the contact check', () => {
    const schema = OPERATOR_MCP_INPUTS['crm.check_can_contact']
    // The default purpose is the strict one: sending needs a verified address.
    expect(schema.parse({ email: ' Person@Example.com ' })).toEqual({
      email: 'person@example.com',
      purpose: 'send',
    })
    expect(schema.parse({ email: 'a@example.com', purpose: 'draft' }).purpose).toBe('draft')
    expect(schema.safeParse({ email: 'nope' }).success).toBe(false)
  })
})

describe('operator MCP truthful outcome semantics', () => {
  it('describes availability-only publish and non-atomic plans honestly', () => {
    const publish = getOperatorToolDefinition('venues.propose_publish')!
    expect(publish.description).toMatch(/availability only/i)
    expect(publish.description).not.toMatch(/Propose publishing a venue/)
    const plan = getOperatorToolDefinition('operator.propose_plan')!
    expect(plan.description).toMatch(/earlier applied steps stay applied/i)
  })

  it('lets support.list report an unrecorded priority as null, not a default', () => {
    const page = OPERATOR_MCP_OUTPUTS['support.list']
    const item = {
      requestId: 'req_1',
      venueId: 'venue_1',
      status: 'OPEN',
      priority: null,
      updatedAt: '2026-09-30T12:00:00.000Z',
      subject: { untrusted: true, text: 'x', truncated: false },
    }
    expect(page.safeParse({ items: [item], nextCursor: null, complete: true }).success).toBe(true)
  })
})

describe('CRM account, address, prospect and import tools', () => {
  it('says plainly that a duplicate resolution is a decision and not a merge', () => {
    const resolution = getOperatorToolDefinition('crm.propose_duplicate_resolution')!
    expect(resolution.description).toMatch(/decision record only/iu)
    expect(resolution.description).toMatch(/does NOT merge/u)
    const list = getOperatorToolDefinition('crm.list_duplicates')!
    expect(list.description).toMatch(/persisted duplicate review pairs only/u)
    expect(list.description).toMatch(/not a live search/u)
  })

  it('binds an import commit to the file, mapping and plan hashes', () => {
    const schema = OPERATOR_MCP_INPUTS['crm.propose_import_commit']
    const base = {
      importId: 'import-1',
      fileHash: 'a'.repeat(64),
      mappingHash: 'b'.repeat(64),
      planHash: 'c'.repeat(64),
      expectedRows: 3,
      operationId: OPERATION_ID,
    }
    expect(schema.safeParse(base).success).toBe(true)
    for (const key of ['fileHash', 'mappingHash', 'planHash', 'expectedRows'] as const) {
      const { [key]: _omitted, ...rest } = base
      void _omitted
      expect(schema.safeParse(rest).success, key).toBe(false)
    }
    expect(schema.safeParse({ ...base, fileHash: 'short' }).success).toBe(false)
    expect(schema.safeParse({ ...base, expectedRows: 0 }).success).toBe(false)
  })

  it('exposes the contact phone and the account version guards on the reads', () => {
    const contact = OPERATOR_MCP_TOOLS.find((tool) => tool.name === 'crm.list_contacts')!
    expect(JSON.stringify(contact.outputSchema)).toContain('"phone"')
    const context = OPERATOR_MCP_TOOLS.find((tool) => tool.name === 'crm.get_account_context')!
    expect(JSON.stringify(context.outputSchema)).toContain('"updatedAt"')
    expect(JSON.stringify(context.outputSchema)).toContain('"tags"')
  })

  it('keeps the new proposal tools in plans and unique in their proposal kinds', () => {
    for (const name of [
      'crm.propose_account_update',
      'crm.propose_contact_address_change',
      'crm.propose_prospect_create',
      'crm.propose_import_commit',
    ] as const) {
      expect(OPERATOR_PLAN_STEP_TOOLS).toContain(name)
      expect(getOperatorToolDefinition(name)?.effect).toBe('proposal')
      expect(getOperatorToolDefinition(name)?.capability).toBe('crm:propose')
    }
  })
})

it('keeps package findings pagination optional and validates explicit finite bounds', () => {
  const base = { tenantId: 'tenant-a', venueId: 'venue-a', payload: { schemaVersion: 3 } }
  const schema = OPERATOR_MCP_INPUTS['venues.check_package']
  expect(schema.parse(base)).not.toHaveProperty('findingsPage')
  for (const kind of ['errors', 'guideQuality', 'authoring', 'otherWarnings', 'venueSetup']) {
    expect(
      schema.safeParse({ ...base, findingsPage: { kind, offset: 0, limit: 100 } }).success,
    ).toBe(true)
  }
  for (const page of [
    { kind: 'other', offset: 0, limit: 1 },
    { kind: 'errors', offset: -1, limit: 1 },
    { kind: 'errors', offset: 0.5, limit: 1 },
    { kind: 'errors', offset: 0, limit: 0 },
    { kind: 'errors', offset: 0, limit: 101 },
    { kind: 'errors', offset: 0, limit: 1.5 },
    { kind: 'errors', offset: Infinity, limit: 1 },
  ])
    expect(schema.safeParse({ ...base, findingsPage: page }).success).toBe(false)
})
