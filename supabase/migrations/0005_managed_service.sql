-- 0005 — Managed finance service: FinanceOS staff, client engagements, onboarding,
-- requests & messages, monthly close with period lock, CA reviews, versioned tax rules,
-- advance-tax workings, tax payments / TDS credits and import batches.
--
-- Breaking changes (see docs/managed-service-plan.md):
--   * document_requests.ca_firm_id becomes nullable (FinanceOS operators also raise requests)
--     and gains the 'responded' status.
--   * business_capabilities() now also grants capabilities to FinanceOS staff on the
--     businesses they serve (admins: all; operators: assigned engagements only).
--   * Posting an entry dated inside a closed month is refused by trigger.

-- ── Profile fields ──────────────────────────────────────────────────────────────────────
alter table public.businesses
  add column if not exists legal_name text,
  add column if not exists industry text,
  add column if not exists existing_software text;

alter table public.ca_firms add column if not exists is_partner boolean not null default false;

alter table public.agent_runs drop constraint if exists agent_runs_agent_check;
alter table public.agent_runs add constraint agent_runs_agent_check
  check (agent in ('document', 'accounting', 'reconciliation', 'analyst', 'compliance', 'tax', 'operations'));

-- ── FinanceOS staff ─────────────────────────────────────────────────────────────────────
create table public.platform_staff (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references public.users (id) on delete cascade,
  invited_email text unique,
  full_name text,
  role text not null check (role in ('admin', 'operator')),
  status text not null default 'invited' check (status in ('active', 'invited', 'disabled')),
  scope text not null default 'all' check (scope in ('all', 'demo')),
  created_by uuid references public.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (user_id is not null or invited_email is not null)
);

create or replace function public.my_staff_role() returns text
language sql stable security definer set search_path = public as $$
  select role from platform_staff where user_id = auth.uid() and status = 'active' limit 1;
$$;

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_staff_role() = 'admin', false);
$$;

-- ── Plans and engagements ───────────────────────────────────────────────────────────────
create table public.service_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  description text,
  inclusions text[] not null default '{}',
  exclusions text[] not null default '{}',
  monthly_fee numeric(14, 2),
  close_requires_ca_review boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.service_engagements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references public.businesses (id) on delete cascade,
  plan_id uuid references public.service_plans (id),
  status text not null default 'onboarding' check (status in ('onboarding', 'active', 'paused', 'ended')),
  start_date date not null,
  inclusions text[] not null default '{}',
  exclusions text[] not null default '{}',
  client_responsibilities text[] not null default '{}',
  financeos_responsibilities text[] not null default '{}',
  ca_responsibilities text[] not null default '{}',
  assigned_operator_id uuid references public.users (id),
  assigned_ca_firm_id uuid references public.ca_firms (id),
  close_requires_ca_review boolean not null default false,
  notes text,
  created_by uuid not null references public.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index service_engagements_operator_idx on public.service_engagements (assigned_operator_id);

-- Staff capabilities on one business. Admins: every business (demo-scope admins: demo
-- businesses only). Operators: businesses whose engagement assigns them, unless ended.
create or replace function public.staff_capabilities(bid uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select case
    when s.role = 'admin' and (s.scope = 'all' or b.is_demo) then array['view','upload','edit','approve','manage']
    when s.role = 'operator' and (s.scope = 'all' or b.is_demo) and exists (
      select 1 from service_engagements e
      where e.business_id = bid and e.assigned_operator_id = auth.uid() and e.status <> 'ended'
    ) then array['view','upload','edit','approve']
    else '{}'::text[] end
  from platform_staff s, businesses b
  where s.user_id = auth.uid() and s.status = 'active' and b.id = bid;
$$;

create or replace function public.business_capabilities(bid uuid) returns text[]
language sql stable security definer set search_path = public as $$
  with member_caps as (
    select case bm.role
      when 'owner' then array['view','upload','edit','approve','manage']
      when 'admin' then array['view','upload','edit','approve','manage']
      when 'accountant' then array['view','upload','edit','approve']
      when 'reviewer' then array['view','approve']
      else array['view'] end as caps
    from business_members bm
    where bm.business_id = bid and bm.user_id = auth.uid() and bm.status = 'active'
  ),
  ca_caps as (
    select array(
      select unnest(case fm.role
        when 'reviewer' then array['view','approve']
        else array['view','upload','edit','approve'] end)
      intersect
      select unnest(case a.access_level
        when 'full' then array['view','upload','edit','approve']
        when 'review' then array['view','approve']
        else array['view'] end)
    ) as caps
    from ca_client_access a
    join ca_firm_members fm on fm.ca_firm_id = a.ca_firm_id
    where a.business_id = bid and a.status = 'active'
      and fm.user_id = auth.uid() and fm.status = 'active'
  ),
  staff_caps as (
    select coalesce(public.staff_capabilities(bid), '{}'::text[]) as caps
  )
  select coalesce(array_agg(distinct c), '{}')
  from (
    select unnest(caps) as c from member_caps
    union
    select unnest(caps) from ca_caps
    union
    select unnest(caps) from staff_caps
  ) s;
$$;

-- ── Onboarding ──────────────────────────────────────────────────────────────────────────
create table public.onboarding_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  key text not null,
  title text not null,
  description text,
  sort_order int not null default 0,
  applicable boolean not null default true,
  status text not null default 'not_requested' check (status in ('not_requested', 'requested', 'received', 'under_review', 'accepted')),
  document_id uuid references public.documents (id) on delete set null,
  notes text,
  updated_by uuid references public.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, key)
);

-- ── Requests (extends document_requests) and messages ──────────────────────────────────
alter table public.document_requests alter column ca_firm_id drop not null;
alter table public.document_requests drop constraint if exists document_requests_status_check;
alter table public.document_requests add constraint document_requests_status_check
  check (status in ('open', 'responded', 'fulfilled', 'cancelled'));
alter table public.document_requests
  add column if not exists request_type text not null default 'document' check (request_type in ('document', 'information', 'approval')),
  add column if not exists requester_role text check (requester_role in ('operator', 'admin', 'ca')),
  add column if not exists onboarding_item_id uuid references public.onboarding_items (id) on delete set null,
  add column if not exists response_text text,
  add column if not exists responded_by uuid references public.users (id),
  add column if not exists responded_at timestamptz,
  add column if not exists resolved_by uuid references public.users (id),
  add column if not exists resolved_at timestamptz;

drop policy if exists document_requests_select on public.document_requests;
drop policy if exists document_requests_insert on public.document_requests;
drop policy if exists document_requests_update on public.document_requests;
create policy document_requests_select on public.document_requests for select
  using (public.has_cap(business_id, 'view') or (ca_firm_id is not null and public.is_firm_member(ca_firm_id)));
create policy document_requests_insert on public.document_requests for insert with check (
  requested_by = auth.uid() and (
    -- CA firm request: the firm must hold an active grant.
    (ca_firm_id is not null and public.is_firm_member(ca_firm_id, array['firm_admin','accountant','reviewer'])
      and exists (select 1 from public.ca_client_access a where a.ca_firm_id = document_requests.ca_firm_id and a.business_id = document_requests.business_id and a.status = 'active'))
    -- FinanceOS request: staff with edit on the client.
    or (ca_firm_id is null and public.my_staff_role() is not null and public.has_cap(business_id, 'edit'))
  )
);
create policy document_requests_update on public.document_requests for update
  using (public.has_any_cap(business_id, array['upload','edit']) or (ca_firm_id is not null and public.is_firm_member(ca_firm_id, array['firm_admin','accountant'])));

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  author_id uuid not null references public.users (id),
  author_role text not null check (author_role in ('client', 'operator', 'admin', 'ca')),
  body text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index messages_business_idx on public.messages (business_id, created_at);

-- ── Monthly close ───────────────────────────────────────────────────────────────────────
create table public.monthly_closes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status text not null default 'open' check (status in ('open', 'in_review', 'changes_requested', 'closed')),
  assigned_to uuid references public.users (id),
  requires_ca_review boolean not null default false,
  submitted_by uuid references public.users (id),
  submitted_at timestamptz,
  review_id uuid,
  closed_by uuid references public.users (id),
  closed_at timestamptz,
  reopened_reason text,
  snapshot jsonb,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, period)
);

create table public.close_tasks (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  close_id uuid not null references public.monthly_closes (id) on delete cascade,
  step int not null check (step between 1 and 12),
  key text not null,
  title text not null,
  mandatory boolean not null default true,
  check_type text not null check (check_type in ('auto', 'manual', 'workflow')),
  status text not null default 'pending' check (status in ('pending', 'done', 'not_applicable')),
  completed_by uuid references public.users (id),
  completed_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (close_id, key)
);

-- Period lock: no entry dated inside a closed month can become posted.
create or replace function public.enforce_period_lock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'posted' and (tg_op = 'INSERT' or old.status is distinct from 'posted') then
    if exists (
      select 1 from monthly_closes c
      where c.business_id = new.business_id and c.period = to_char(new.entry_date, 'YYYY-MM') and c.status = 'closed'
    ) then
      raise exception 'Period % is closed; entries dated in it cannot be posted', to_char(new.entry_date, 'YYYY-MM');
    end if;
  end if;
  return new;
end $$;
create trigger journal_entries_period_lock
  before insert or update of status on public.journal_entries
  for each row execute function public.enforce_period_lock();

-- ── Professional reviews ────────────────────────────────────────────────────────────────
create table public.review_requests (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  ca_firm_id uuid references public.ca_firms (id),
  subject_type text not null check (subject_type in ('monthly_close', 'tax_estimate')),
  subject_id uuid not null,
  title text not null,
  period_label text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'changes_requested', 'withdrawn')),
  requested_by uuid not null references public.users (id),
  decided_by uuid references public.users (id),
  decided_at timestamptz,
  decision_comment text,
  snapshot jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index review_requests_firm_idx on public.review_requests (ca_firm_id, status);
alter table public.monthly_closes add constraint monthly_closes_review_fk foreign key (review_id) references public.review_requests (id) on delete set null;

create table public.review_comments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  review_id uuid not null references public.review_requests (id) on delete cascade,
  author_id uuid not null references public.users (id),
  author_role text not null check (author_role in ('client', 'operator', 'admin', 'ca')),
  anchor text,
  body text not null,
  created_at timestamptz not null default now()
);

-- Only a member (firm_admin/reviewer/accountant with approve) of the addressed firm may decide.
create or replace function public.guard_review_decision() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and new.status in ('approved', 'rejected', 'changes_requested') then
    if old.status <> 'pending' then
      raise exception 'Review % is already decided', old.id;
    end if;
    if new.ca_firm_id is null or not public.is_firm_member(new.ca_firm_id) or not public.has_cap(new.business_id, 'approve') then
      raise exception 'Only a reviewer from the addressed CA firm can decide this review';
    end if;
    new.decided_by := auth.uid();
    new.decided_at := coalesce(new.decided_at, now());
  end if;
  return new;
end $$;
create trigger review_requests_guard_decision
  before update on public.review_requests
  for each row execute function public.guard_review_decision();

-- ── Tax rules, estimates, payments, credits ─────────────────────────────────────────────
create table public.tax_rule_versions (
  id uuid primary key default gen_random_uuid(),
  rule_key text not null,
  version int not null,
  label text not null,
  tax_year text not null check (tax_year ~ '^\d{4}-\d{2}$'),
  effective_from date not null,
  effective_to date not null,
  entity_category text not null check (entity_category in ('domestic_company', 'firm_llp', 'individual_huf')),
  regime text not null,
  config jsonb not null,
  source_references text[] not null default '{}',
  last_verified_on date,
  status text not null default 'draft' check (status in ('draft', 'pending_review', 'approved', 'retired')),
  created_by uuid references public.users (id),
  submitted_by uuid references public.users (id),
  approved_by uuid references public.users (id),
  approved_at timestamptz,
  approver_firm_id uuid references public.ca_firms (id),
  approver_membership_no text,
  approval_note text,
  scope_business_id uuid references public.businesses (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (rule_key, version),
  -- An approved rule always records who approved it, for which firm, and when it was verified.
  check (status <> 'approved' or (approved_by is not null and approver_firm_id is not null and last_verified_on is not null and approver_membership_no is not null)),
  check (approved_by is null or (approved_by is distinct from created_by and approved_by is distinct from submitted_by))
);

create table public.tax_estimates (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  tax_year text not null,
  revision int not null,
  status text not null default 'draft' check (status in ('draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'superseded')),
  entity_category text not null,
  regime text,
  inputs jsonb not null,
  rule_version_id uuid references public.tax_rule_versions (id),
  result jsonb,
  engine_version text,
  computed_at timestamptz,
  prepared_by uuid not null references public.users (id),
  review_id uuid references public.review_requests (id) on delete set null,
  approved_by uuid references public.users (id),
  approved_at timestamptz,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, tax_year, revision)
);

-- An estimate can only be approved through a CA review that approved it, using an approved rule.
create or replace function public.guard_estimate_approval() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    if not exists (select 1 from tax_rule_versions r where r.id = new.rule_version_id and r.status = 'approved') then
      raise exception 'Estimate uses a tax-rule version that is not approved';
    end if;
    if new.review_id is null or not exists (
      select 1 from review_requests rv where rv.id = new.review_id and rv.ca_firm_id is not null and public.is_firm_member(rv.ca_firm_id)
    ) then
      raise exception 'Only the reviewing CA firm can approve an estimate';
    end if;
  end if;
  return new;
end $$;
create trigger tax_estimates_guard_approval
  before update on public.tax_estimates
  for each row execute function public.guard_estimate_approval();

create table public.tax_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  tax_year text not null,
  tax_type text not null check (tax_type in ('advance_tax', 'self_assessment', 'tds_deposit', 'other')),
  payment_date date not null check (payment_date <= current_date),
  amount numeric(14, 2) not null check (amount > 0),
  challan_reference text,
  document_id uuid references public.documents (id) on delete set null,
  notes text,
  recorded_by uuid not null references public.users (id),
  verified_by uuid references public.users (id),
  verified_at timestamptz,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (verified_by is null or verified_by <> recorded_by)
);

create table public.tds_credits (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  tax_year text not null,
  kind text not null check (kind in ('tds', 'tcs')),
  deductor_name text not null,
  deductor_tan text,
  section text,
  quarter text check (quarter in ('Q1', 'Q2', 'Q3', 'Q4')),
  gross_amount numeric(14, 2) not null default 0,
  tax_amount numeric(14, 2) not null check (tax_amount > 0),
  source text not null check (source in ('form_26as', 'ais', 'certificate', 'client_provided')),
  status text not null default 'unverified' check (status in ('unverified', 'verified', 'mismatch')),
  document_id uuid references public.documents (id) on delete set null,
  recorded_by uuid not null references public.users (id),
  verified_by uuid references public.users (id),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.integration_imports (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  source text not null check (source in ('tally', 'zoho_books')),
  kind text not null,
  file_name text not null,
  status text not null check (status in ('validated', 'failed', 'applied')),
  row_count int not null default 0,
  error_count int not null default 0,
  errors text[] not null default '{}',
  preview jsonb not null default '[]',
  created_by uuid not null references public.users (id),
  applied_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['platform_staff', 'service_plans', 'service_engagements', 'onboarding_items', 'monthly_closes', 'close_tasks',
    'review_requests', 'tax_rule_versions', 'tax_estimates', 'tax_payments', 'tds_credits', 'integration_imports'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- ── Row-level security ──────────────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['platform_staff', 'service_plans', 'service_engagements', 'onboarding_items', 'messages', 'monthly_closes',
    'close_tasks', 'review_requests', 'review_comments', 'tax_rule_versions', 'tax_estimates', 'tax_payments', 'tds_credits', 'integration_imports'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Staff records: each person sees their own row; admins see all. Writes go through the
-- server (service role) after the application checks the actor is an admin.
create policy platform_staff_select on public.platform_staff for select using (user_id = auth.uid() or public.is_platform_admin());

-- Plans are catalogue data; tax rules are platform configuration, readable by signed-in users
-- (scoped demo rules only to people who can see that business). Writes: service role only.
create policy service_plans_select on public.service_plans for select using (auth.uid() is not null);
create policy tax_rules_select on public.tax_rule_versions for select using (auth.uid() is not null and (scope_business_id is null or public.has_cap(scope_business_id, 'view')));

-- Engagements: visible to anyone with view on the client; changed only by FinanceOS admins.
create policy engagements_select on public.service_engagements for select using (public.has_cap(business_id, 'view'));
create policy engagements_write on public.service_engagements for all using (public.is_platform_admin() and public.has_cap(business_id, 'manage')) with check (public.is_platform_admin() and public.has_cap(business_id, 'manage'));

create policy onboarding_select on public.onboarding_items for select using (public.has_cap(business_id, 'view'));
create policy onboarding_write on public.onboarding_items for all
  using (public.my_staff_role() is not null and public.has_cap(business_id, 'edit'))
  with check (public.my_staff_role() is not null and public.has_cap(business_id, 'edit'));

create policy messages_select on public.messages for select using (public.has_cap(business_id, 'view'));
create policy messages_insert on public.messages for insert with check (author_id = auth.uid() and public.has_cap(business_id, 'view'));

create policy closes_select on public.monthly_closes for select using (public.has_cap(business_id, 'view'));
create policy closes_insert on public.monthly_closes for insert with check (public.has_cap(business_id, 'edit'));
create policy closes_update on public.monthly_closes for update using (public.has_any_cap(business_id, array['edit','approve']));
create policy close_tasks_select on public.close_tasks for select using (public.has_cap(business_id, 'view'));
create policy close_tasks_write on public.close_tasks for all using (public.has_any_cap(business_id, array['edit','approve'])) with check (public.has_any_cap(business_id, array['edit','approve']));

-- Reviews: the client's people and FinanceOS staff see them; a CA only sees those addressed to its firm.
create policy reviews_select on public.review_requests for select using (
  public.has_cap(business_id, 'view') and (
    public.my_staff_role() is not null
    or exists (select 1 from business_members bm where bm.business_id = review_requests.business_id and bm.user_id = auth.uid() and bm.status = 'active')
    or (ca_firm_id is not null and public.is_firm_member(ca_firm_id))
  )
);
create policy reviews_insert on public.review_requests for insert with check (requested_by = auth.uid() and public.has_cap(business_id, 'edit'));
create policy reviews_update on public.review_requests for update using (public.has_any_cap(business_id, array['edit','approve']));
-- Review comments are between FinanceOS staff and the addressed CA firm.
create policy review_comments_select on public.review_comments for select using (
  public.has_cap(business_id, 'view')
  and (public.my_staff_role() is not null or exists (select 1 from review_requests r where r.id = review_comments.review_id and r.ca_firm_id is not null and public.is_firm_member(r.ca_firm_id)))
);
create policy review_comments_insert on public.review_comments for insert with check (
  author_id = auth.uid() and public.has_cap(business_id, 'view')
  and (public.my_staff_role() is not null or exists (select 1 from review_requests r where r.id = review_comments.review_id and r.ca_firm_id is not null and public.is_firm_member(r.ca_firm_id)))
);

create policy estimates_select on public.tax_estimates for select using (public.has_cap(business_id, 'view'));
create policy estimates_insert on public.tax_estimates for insert with check (prepared_by = auth.uid() and public.has_cap(business_id, 'edit') and status = 'draft');
create policy estimates_update on public.tax_estimates for update using (public.has_any_cap(business_id, array['edit','approve']));

create policy tax_payments_select on public.tax_payments for select using (public.has_cap(business_id, 'view'));
create policy tax_payments_insert on public.tax_payments for insert with check (recorded_by = auth.uid() and public.has_cap(business_id, 'edit'));
create policy tax_payments_update on public.tax_payments for update using (public.has_cap(business_id, 'approve'));
create policy tds_select on public.tds_credits for select using (public.has_cap(business_id, 'view'));
create policy tds_insert on public.tds_credits for insert with check (recorded_by = auth.uid() and public.has_cap(business_id, 'edit') and status = 'unverified');
create policy tds_update on public.tds_credits for update using (public.has_cap(business_id, 'approve'));

create policy imports_select on public.integration_imports for select using (public.has_cap(business_id, 'view'));
create policy imports_insert on public.integration_imports for insert with check (created_by = auth.uid() and public.has_cap(business_id, 'edit'));
create policy imports_update on public.integration_imports for update using (public.has_cap(business_id, 'edit'));

-- Platform-level audit events (tax rules) have no business; only admins read them.
drop policy if exists audit_select on public.audit_logs;
create policy audit_select on public.audit_logs for select using (
  (business_id is not null and public.has_cap(business_id, 'view')) or (business_id is null and public.is_platform_admin())
);
