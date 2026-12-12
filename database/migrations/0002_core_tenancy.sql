-- 0002 Core tenancy tables (Technical Spec §5, M2 plan §6).
-- No sensitive personal data: user_profiles holds only full_name + email.
-- Safe to re-run: create-if-missing only. Nothing here drops or rewrites data.

create table if not exists public.companies (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null check (char_length(name) between 2 and 120),
  slug                     text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  status                   text not null default 'trial'
                             check (status in ('trial', 'active', 'suspended', 'cancelled')),
  plan_code                text,
  plan_version             integer,
  employee_limit           integer check (employee_limit is null or employee_limit >= 0),
  monthly_ai_credit_limit  integer check (monthly_ai_credit_limit is null or monthly_ai_credit_limit >= 0),
  billing_status           text not null default 'not_configured'
                             check (billing_status in ('not_configured', 'trial', 'active', 'past_due', 'cancelled')),
  timezone                 text not null default 'Africa/Johannesburg',
  hr_managers_can_invite   boolean not null default true,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create table if not exists public.user_profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text check (full_name is null or char_length(full_name) <= 200),
  email       text not null check (email = lower(email) and char_length(email) <= 254),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.company_memberships (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies (id),
  user_id     uuid not null references public.user_profiles (id) on delete cascade,
  role        text not null check (role in ('company_admin', 'hr_manager', 'line_manager', 'employee')),
  status      text not null default 'active' check (status in ('active', 'deactivated')),
  invited_by  uuid references public.user_profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint company_memberships_company_user_key unique (company_id, user_id),
  constraint company_memberships_company_id_id_key unique (company_id, id)
);
create index if not exists company_memberships_user_idx on public.company_memberships (user_id);
create index if not exists company_memberships_company_role_idx
  on public.company_memberships (company_id, role, status);

create table if not exists public.company_invitations (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies (id),
  email         text not null check (email = lower(email) and char_length(email) <= 254),
  role          text not null check (role in ('company_admin', 'hr_manager', 'line_manager', 'employee')),
  status        text not null default 'pending' check (status in ('pending', 'accepted', 'revoked', 'expired')),
  invited_by    uuid references public.user_profiles (id) on delete set null,
  accepted_by   uuid references public.user_profiles (id) on delete set null,
  accepted_at   timestamptz,
  revoked_at    timestamptz,
  expires_at    timestamptz not null,
  last_sent_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint company_invitations_company_id_id_key unique (company_id, id)
);
create unique index if not exists company_invitations_pending_email_key
  on public.company_invitations (company_id, email) where status = 'pending';
create index if not exists company_invitations_company_status_idx
  on public.company_invitations (company_id, status);

-- OwenTech platform owners. Managed by Owen with SQL only; the API can read only the caller's own row.
create table if not exists public.platform_admins (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now()
);

-- updated_at triggers (create-if-missing).
do $$
declare
  t text;
begin
  foreach t in array array['companies', 'user_profiles', 'company_memberships', 'company_invitations']
  loop
    if not exists (
      select 1 from pg_trigger
      where tgname = t || '_touch_updated_at' and tgrelid = ('public.' || t)::regclass
    ) then
      execute format(
        'create trigger %I before update on public.%I for each row execute function app.touch_updated_at()',
        t || '_touch_updated_at', t
      );
    end if;
  end loop;
end
$$;
