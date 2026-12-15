-- FinanceOS — Row Level Security
-- Tenant isolation is enforced by Postgres for every query made with a user's JWT.
-- Capability model mirrors src/lib/auth/permissions.ts:
--   owner/admin: view upload edit approve manage | accountant: view upload edit approve
--   reviewer: view approve | viewer: view
--   CA firm member: firm-role capabilities ∩ access level granted by the business
--     (full: view upload edit approve | review: view approve | read: view)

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
  )
  select coalesce(array_agg(distinct c), '{}')
  from (
    select unnest(caps) as c from member_caps
    union
    select unnest(caps) from ca_caps
  ) s;
$$;

create or replace function public.has_cap(bid uuid, cap text) returns boolean
language sql stable security definer set search_path = public as $$
  select cap = any(public.business_capabilities(bid));
$$;

create or replace function public.has_any_cap(bid uuid, caps text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select public.business_capabilities(bid) && caps;
$$;

create or replace function public.is_firm_member(fid uuid, roles text[] default array['firm_admin','accountant','reviewer'])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from ca_firm_members
    where ca_firm_id = fid and user_id = auth.uid() and status = 'active' and role = any(roles)
  );
$$;

-- Safe uuid parse for storage paths.
create or replace function public.try_uuid(t text) returns uuid
language plpgsql immutable as $$
begin
  return t::uuid;
exception when others then
  return null;
end $$;

-- Enable RLS everywhere.
do $$
declare t text;
begin
  foreach t in array array[
    'users', 'businesses', 'business_members', 'ca_firms', 'ca_firm_members', 'ca_client_access',
    'chart_of_accounts', 'vendors', 'customers', 'compliance_tasks', 'document_requests', 'documents',
    'extracted_document_data', 'journal_entries', 'journal_entry_lines', 'invoices', 'payments',
    'bank_accounts', 'bank_transactions', 'reconciliation_matches', 'audit_logs', 'notifications', 'agent_runs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- users: a user can read and update only their own profile.
create policy users_select_self on public.users for select using (id = auth.uid());
create policy users_update_self on public.users for update using (id = auth.uid()) with check (id = auth.uid());

-- businesses
-- (created_by clause: INSERT … RETURNING is checked before the owner-membership trigger runs)
create policy businesses_select on public.businesses for select using (public.has_cap(id, 'view') or created_by = auth.uid());
create policy businesses_insert on public.businesses for insert with check (created_by = auth.uid());
create policy businesses_update on public.businesses for update using (public.has_cap(id, 'manage')) with check (public.has_cap(id, 'manage'));

-- business_members
create policy business_members_select on public.business_members for select
  using (user_id = auth.uid() or public.has_cap(business_id, 'view'));
create policy business_members_insert on public.business_members for insert
  with check (public.has_cap(business_id, 'manage') and role <> 'owner');
create policy business_members_update on public.business_members for update
  using (public.has_cap(business_id, 'manage')) with check (public.has_cap(business_id, 'manage'));
create policy business_members_delete on public.business_members for delete
  using (public.has_cap(business_id, 'manage') and role <> 'owner');

-- ca_firms: members see their firm; businesses see firms they have a relationship with.
create policy ca_firms_select on public.ca_firms for select using (
  public.is_firm_member(id)
  or created_by = auth.uid()
  or exists (select 1 from public.ca_client_access a where a.ca_firm_id = id and public.has_cap(a.business_id, 'view'))
);
create policy ca_firms_insert on public.ca_firms for insert with check (created_by = auth.uid());
create policy ca_firms_update on public.ca_firms for update using (public.is_firm_member(id, array['firm_admin']));

create policy ca_firm_members_select on public.ca_firm_members for select using (user_id = auth.uid() or public.is_firm_member(ca_firm_id));
create policy ca_firm_members_insert on public.ca_firm_members for insert with check (public.is_firm_member(ca_firm_id, array['firm_admin']));
create policy ca_firm_members_update on public.ca_firm_members for update using (public.is_firm_member(ca_firm_id, array['firm_admin']));
create policy ca_firm_members_delete on public.ca_firm_members for delete using (public.is_firm_member(ca_firm_id, array['firm_admin']));

-- ca_client_access: only the BUSINESS can grant/approve/revoke (CA requests go through a
-- server-side function that only creates 'requested' rows).
create policy ca_client_access_select on public.ca_client_access for select
  using (public.is_firm_member(ca_firm_id) or public.has_cap(business_id, 'view'));
create policy ca_client_access_insert on public.ca_client_access for insert
  with check (public.has_cap(business_id, 'manage'));
create policy ca_client_access_update on public.ca_client_access for update
  using (public.has_cap(business_id, 'manage')) with check (public.has_cap(business_id, 'manage'));

-- Generic tenant tables -----------------------------------------------------
-- select: view | insert/update: listed caps | delete: edit
create policy coa_select on public.chart_of_accounts for select using (public.has_cap(business_id, 'view'));
create policy coa_insert on public.chart_of_accounts for insert with check (public.has_any_cap(business_id, array['edit','manage']));
create policy coa_update on public.chart_of_accounts for update using (public.has_cap(business_id, 'edit'));

create policy vendors_select on public.vendors for select using (public.has_cap(business_id, 'view'));
create policy vendors_insert on public.vendors for insert with check (public.has_cap(business_id, 'edit'));
create policy vendors_update on public.vendors for update using (public.has_cap(business_id, 'edit'));
create policy vendors_delete on public.vendors for delete using (public.has_cap(business_id, 'edit'));

create policy customers_select on public.customers for select using (public.has_cap(business_id, 'view'));
create policy customers_insert on public.customers for insert with check (public.has_cap(business_id, 'edit'));
create policy customers_update on public.customers for update using (public.has_cap(business_id, 'edit'));
create policy customers_delete on public.customers for delete using (public.has_cap(business_id, 'edit'));

create policy compliance_select on public.compliance_tasks for select using (public.has_cap(business_id, 'view'));
create policy compliance_insert on public.compliance_tasks for insert with check (public.has_cap(business_id, 'edit'));
create policy compliance_update on public.compliance_tasks for update using (public.has_any_cap(business_id, array['edit','approve']));
create policy compliance_delete on public.compliance_tasks for delete using (public.has_cap(business_id, 'edit'));

create policy document_requests_select on public.document_requests for select
  using (public.has_cap(business_id, 'view') or public.is_firm_member(ca_firm_id));
create policy document_requests_insert on public.document_requests for insert with check (
  public.is_firm_member(ca_firm_id, array['firm_admin','accountant'])
  and exists (select 1 from public.ca_client_access a where a.ca_firm_id = document_requests.ca_firm_id and a.business_id = document_requests.business_id and a.status = 'active')
);
create policy document_requests_update on public.document_requests for update
  using (public.has_cap(business_id, 'upload') or public.is_firm_member(ca_firm_id, array['firm_admin','accountant']));

create policy documents_select on public.documents for select using (public.has_cap(business_id, 'view'));
create policy documents_insert on public.documents for insert with check (public.has_cap(business_id, 'upload') and uploaded_by = auth.uid());
create policy documents_update on public.documents for update using (public.has_any_cap(business_id, array['upload','edit','approve']));
create policy documents_delete on public.documents for delete using (public.has_cap(business_id, 'edit'));

create policy extracted_select on public.extracted_document_data for select using (public.has_cap(business_id, 'view'));
create policy extracted_insert on public.extracted_document_data for insert with check (public.has_any_cap(business_id, array['upload','edit']));
create policy extracted_update on public.extracted_document_data for update using (public.has_any_cap(business_id, array['upload','edit','approve']));
create policy extracted_delete on public.extracted_document_data for delete using (public.has_cap(business_id, 'edit'));

create policy je_select on public.journal_entries for select using (public.has_cap(business_id, 'view'));
create policy je_insert on public.journal_entries for insert with check (public.has_any_cap(business_id, array['edit','approve']) and created_by = auth.uid());
create policy je_update on public.journal_entries for update using (public.has_any_cap(business_id, array['edit','approve']));
create policy je_delete on public.journal_entries for delete using (public.has_cap(business_id, 'edit'));

create policy jel_select on public.journal_entry_lines for select using (public.has_cap(business_id, 'view'));
create policy jel_insert on public.journal_entry_lines for insert with check (public.has_any_cap(business_id, array['edit','approve']));
create policy jel_update on public.journal_entry_lines for update using (public.has_any_cap(business_id, array['edit','approve']));
create policy jel_delete on public.journal_entry_lines for delete using (public.has_any_cap(business_id, array['edit','approve']));

create policy invoices_select on public.invoices for select using (public.has_cap(business_id, 'view'));
create policy invoices_insert on public.invoices for insert with check (public.has_any_cap(business_id, array['edit','approve']));
create policy invoices_update on public.invoices for update using (public.has_any_cap(business_id, array['edit','approve']));

create policy payments_select on public.payments for select using (public.has_cap(business_id, 'view'));
create policy payments_insert on public.payments for insert with check (public.has_cap(business_id, 'approve') and created_by = auth.uid());

create policy bank_accounts_select on public.bank_accounts for select using (public.has_cap(business_id, 'view'));
create policy bank_accounts_insert on public.bank_accounts for insert with check (public.has_any_cap(business_id, array['edit','manage']));
create policy bank_accounts_update on public.bank_accounts for update using (public.has_any_cap(business_id, array['edit','manage']));

create policy bank_txn_select on public.bank_transactions for select using (public.has_cap(business_id, 'view'));
create policy bank_txn_insert on public.bank_transactions for insert with check (public.has_cap(business_id, 'upload'));
create policy bank_txn_update on public.bank_transactions for update using (public.has_any_cap(business_id, array['edit','approve','upload']));

create policy recon_select on public.reconciliation_matches for select using (public.has_cap(business_id, 'view'));
create policy recon_insert on public.reconciliation_matches for insert with check (public.has_any_cap(business_id, array['edit','approve']));
create policy recon_update on public.reconciliation_matches for update using (public.has_any_cap(business_id, array['edit','approve']));
create policy recon_delete on public.reconciliation_matches for delete using (public.has_any_cap(business_id, array['edit','approve']));

-- audit_logs: append-only. No update/delete policies exist, so nobody (except the
-- service role) can alter history.
create policy audit_select on public.audit_logs for select using (public.has_cap(business_id, 'view'));
create policy audit_insert on public.audit_logs for insert with check (public.has_cap(business_id, 'view') and actor_id = auth.uid());

-- notifications: private to the recipient; created server-side with the service role.
create policy notifications_select on public.notifications for select using (user_id = auth.uid());
create policy notifications_update on public.notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy agent_runs_select on public.agent_runs for select using (public.has_cap(business_id, 'view'));
create policy agent_runs_insert on public.agent_runs for insert with check (public.has_cap(business_id, 'view') and created_by = auth.uid());
