-- Operator-selectable processing tier and reasoning effort, independent of the model key.
-- Additive and nullable: existing rows keep resolving exactly as before (the *_set flags default false).
ALTER TABLE "ai_workload_configuration_overrides"
  ADD COLUMN "service_tier" VARCHAR(16),
  ADD COLUMN "service_tier_set" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reasoning_effort" VARCHAR(16),
  ADD COLUMN "reasoning_effort_set" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ai_scoped_workload_configuration_overrides"
  ADD COLUMN "service_tier" VARCHAR(16),
  ADD COLUMN "service_tier_set" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reasoning_effort" VARCHAR(16),
  ADD COLUMN "reasoning_effort_set" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ai_workload_configuration_overrides"
  ADD CONSTRAINT "ai_workload_configuration_overrides_service_tier_check"
    CHECK ("service_tier" IS NULL OR "service_tier" IN ('standard', 'fast')),
  ADD CONSTRAINT "ai_workload_configuration_overrides_reasoning_effort_check"
    CHECK ("reasoning_effort" IS NULL OR "reasoning_effort" IN ('none', 'low', 'medium', 'high'));

ALTER TABLE "ai_scoped_workload_configuration_overrides"
  ADD CONSTRAINT "ai_scoped_workload_configuration_overrides_service_tier_check"
    CHECK ("service_tier" IS NULL OR "service_tier" IN ('standard', 'fast')),
  ADD CONSTRAINT "ai_scoped_workload_configuration_overrides_reasoning_effort_check"
    CHECK ("reasoning_effort" IS NULL OR "reasoning_effort" IN ('none', 'low', 'medium', 'high'));
