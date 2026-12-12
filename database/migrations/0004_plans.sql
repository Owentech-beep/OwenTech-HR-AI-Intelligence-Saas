-- 0004 Plan catalogue and tenant subscriptions (ADR-009, Technical Spec §5 commercial tables).
-- Seed rows are PLACEHOLDERS from the PRD draft (§ pricing table), status = 'draft', not enforced until M7.
-- Money is numeric (never float). Safe to re-run: create-if-missing + insert ... on conflict do nothing.

create table if not exists public.plan_catalog (
  id                         uuid primary key default gen_random_uuid(),
  code                       text not null check (code ~ '^[a-z][a-z0-9_]*$'),
  version                    integer not null check (version >= 1),
  name                       text not null,
  monthly_fee_zar            numeric(12, 2) not null check (monthly_fee_zar >= 0),
  onboarding_fee_zar         numeric(12, 2) check (onboarding_fee_zar is null or onboarding_fee_zar >= 0),
  employee_seat_cap          integer check (employee_seat_cap is null or employee_seat_cap >= 0),
  monthly_ai_unit_allowance  integer not null check (monthly_ai_unit_allowance >= 0),
  features_json              jsonb not null default '{}'::jsonb check (jsonb_typeof(features_json) = 'object'),
  status                     text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  active_from                timestamptz,
  active_to                  timestamptz,
  created_at                 timestamptz not null default now(),
  constraint plan_catalog_code_version_key unique (code, version),
  constraint plan_catalog_active_range check (active_to is null or active_from is null or active_to > active_from)
);

insert into public.plan_catalog
  (code, version, name, monthly_fee_zar, onboarding_fee_zar, employee_seat_cap, monthly_ai_unit_allowance, status)
values
  ('essential',    1, 'Essential',     2999.00,  7500.00,  50, 1000, 'draft'),
  ('professional', 1, 'Professional',  7500.00, 15000.00, 150, 3000, 'draft'),
  ('business',     1, 'Business',     15000.00, 30000.00, 500, 7500, 'draft')
on conflict (code, version) do nothing;

create table if not exists public.tenant_subscriptions (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references public.companies (id),
  plan_catalog_id       uuid not null references public.plan_catalog (id),
  status                text not null default 'trial'
                          check (status in ('trial', 'active', 'past_due', 'cancelled')),
  billing_provider      text,
  billing_provider_ref  text check (billing_provider_ref is null or char_length(billing_provider_ref) <= 200),
  current_period_start  timestamptz,
  current_period_end    timestamptz,
  renews_at             timestamptz,
  cancelled_at          timestamptz,
  last_invoice_ref      text check (last_invoice_ref is null or char_length(last_invoice_ref) <= 200),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint tenant_subscriptions_company_id_id_key unique (company_id, id)
);
create index if not exists tenant_subscriptions_company_idx on public.tenant_subscriptions (company_id, status);

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'tenant_subscriptions_touch_updated_at' and tgrelid = 'public.tenant_subscriptions'::regclass
  ) then
    create trigger tenant_subscriptions_touch_updated_at
      before update on public.tenant_subscriptions
      for each row execute function app.touch_updated_at();
  end if;
end
$$;
