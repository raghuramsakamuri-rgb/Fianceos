-- FinanceOS — faster Row Level Security for reads.
--
-- Every SELECT policy used `public.has_cap(business_id, 'view')`, which Postgres evaluates
-- once PER ROW (each call runs the member, CA-grant and staff look-ups again). Reading a
-- ledger of a few hundred lines therefore ran hundreds of capability queries; measured on
-- the live project at ~1.3 ms per row for a CA user.
--
-- `my_business_ids(cap)` returns, once, every business where the current user holds `cap`.
-- Wrapped in a scalar sub-select — `business_id = any ((select public.my_business_ids('view'))::uuid[])`
-- — Postgres evaluates it a single time per statement (an InitPlan), and each row is then a
-- plain array membership test. The access rules are unchanged: the function mirrors
-- business_capabilities() exactly (tests/postgres-seed.test.ts checks they agree).
-- Write policies (insert/update/delete) keep has_cap: they touch few rows.

create or replace function public.my_business_ids(cap text) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct bid), '{}'::uuid[]) from (
    -- Business members, by role.
    select bm.business_id as bid
    from business_members bm
    where bm.user_id = auth.uid() and bm.status = 'active'
      and cap = any(case bm.role
        when 'owner' then array['view','upload','edit','approve','manage']
        when 'admin' then array['view','upload','edit','approve','manage']
        when 'accountant' then array['view','upload','edit','approve']
        when 'reviewer' then array['view','approve']
        else array['view'] end)
    union all
    -- CA firm members: firm-role capabilities ∩ the access level the business granted.
    select a.business_id
    from ca_client_access a
    join ca_firm_members fm on fm.ca_firm_id = a.ca_firm_id
    where a.status = 'active' and fm.user_id = auth.uid() and fm.status = 'active'
      and cap = any(case fm.role when 'reviewer' then array['view','approve'] else array['view','upload','edit','approve'] end)
      and cap = any(case a.access_level
        when 'full' then array['view','upload','edit','approve']
        when 'review' then array['view','approve']
        else array['view'] end)
    union all
    -- FinanceOS staff (see staff_capabilities()).
    select b.id
    from platform_staff s
    join businesses b on (s.scope = 'all' or b.is_demo)
    where s.user_id = auth.uid() and s.status = 'active'
      and (
        (s.role = 'admin' and cap = any(array['view','upload','edit','approve','manage']))
        or (s.role = 'operator' and cap = any(array['view','upload','edit','approve'])
            and exists (select 1 from service_engagements e where e.business_id = b.id and e.assigned_operator_id = auth.uid() and e.status <> 'ended'))
      )
  ) ids;
$$;

grant execute on function public.my_business_ids(text) to authenticated, service_role;

-- Plain tenant tables: visible when the user can view the business.
do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('agent_runs', 'agent_runs_select'),
      ('bank_accounts', 'bank_accounts_select'),
      ('bank_transactions', 'bank_txn_select'),
      ('chart_of_accounts', 'coa_select'),
      ('close_tasks', 'close_tasks_select'),
      ('compliance_tasks', 'compliance_select'),
      ('customers', 'customers_select'),
      ('documents', 'documents_select'),
      ('extracted_document_data', 'extracted_select'),
      ('integration_imports', 'imports_select'),
      ('invoices', 'invoices_select'),
      ('journal_entries', 'je_select'),
      ('journal_entry_lines', 'jel_select'),
      ('messages', 'messages_select'),
      ('monthly_closes', 'closes_select'),
      ('onboarding_items', 'onboarding_select'),
      ('payments', 'payments_select'),
      ('reconciliation_matches', 'recon_select'),
      ('service_engagements', 'engagements_select'),
      ('tax_estimates', 'estimates_select'),
      ('tax_payments', 'tax_payments_select'),
      ('tds_credits', 'tds_select'),
      ('vendors', 'vendors_select')
    ) as x(tbl, pol)
  loop
    execute format('drop policy if exists %I on public.%I', t.pol, t.tbl);
    execute format('create policy %I on public.%I for select using (business_id = any ((select public.my_business_ids(%L))::uuid[]))', t.pol, t.tbl, 'view');
  end loop;
end $$;

-- Policies with extra conditions: same rules, set-based check.
drop policy if exists businesses_select on public.businesses;
create policy businesses_select on public.businesses for select
  using (id = any ((select public.my_business_ids('view'))::uuid[]) or created_by = auth.uid());

drop policy if exists business_members_select on public.business_members;
create policy business_members_select on public.business_members for select
  using (user_id = auth.uid() or business_id = any ((select public.my_business_ids('view'))::uuid[]));

drop policy if exists ca_client_access_select on public.ca_client_access;
create policy ca_client_access_select on public.ca_client_access for select
  using (public.is_firm_member(ca_firm_id) or business_id = any ((select public.my_business_ids('view'))::uuid[]));

drop policy if exists ca_firms_select on public.ca_firms;
create policy ca_firms_select on public.ca_firms for select using (
  public.is_firm_member(id)
  or created_by = auth.uid()
  or exists (select 1 from public.ca_client_access a where a.ca_firm_id = id and a.business_id = any ((select public.my_business_ids('view'))::uuid[]))
);

drop policy if exists document_requests_select on public.document_requests;
create policy document_requests_select on public.document_requests for select
  using (business_id = any ((select public.my_business_ids('view'))::uuid[]) or (ca_firm_id is not null and public.is_firm_member(ca_firm_id)));

drop policy if exists reviews_select on public.review_requests;
create policy reviews_select on public.review_requests for select using (
  business_id = any ((select public.my_business_ids('view'))::uuid[]) and (
    (select public.my_staff_role()) is not null
    or exists (select 1 from business_members bm where bm.business_id = review_requests.business_id and bm.user_id = auth.uid() and bm.status = 'active')
    or (ca_firm_id is not null and public.is_firm_member(ca_firm_id))
  )
);

drop policy if exists review_comments_select on public.review_comments;
create policy review_comments_select on public.review_comments for select using (
  business_id = any ((select public.my_business_ids('view'))::uuid[])
  and ((select public.my_staff_role()) is not null or exists (select 1 from review_requests r where r.id = review_comments.review_id and r.ca_firm_id is not null and public.is_firm_member(r.ca_firm_id)))
);

drop policy if exists audit_select on public.audit_logs;
create policy audit_select on public.audit_logs for select using (
  (business_id is not null and business_id = any ((select public.my_business_ids('view'))::uuid[]))
  or (business_id is null and (select public.is_platform_admin()))
);

drop policy if exists tax_rules_select on public.tax_rule_versions;
create policy tax_rules_select on public.tax_rule_versions for select
  using (auth.uid() is not null and (scope_business_id is null or scope_business_id = any ((select public.my_business_ids('view'))::uuid[])));
