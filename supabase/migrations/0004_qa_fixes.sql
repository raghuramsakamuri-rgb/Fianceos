-- FinanceOS — fixes from the QA pass.

-- 1. A rejected/reversed invoice is cancelled; the same invoice may then be re-submitted.
drop index if exists public.invoices_unique_number;
create unique index invoices_unique_number on public.invoices (business_id, direction, invoice_number, coalesce(vendor_id, customer_id))
  where status <> 'cancelled';

-- 2. Reversing or rejecting a payment entry voids its payment row.
create policy payments_delete on public.payments for delete using (public.has_cap(business_id, 'approve'));

-- 3. A party's default account must belong to the same business (no cross-tenant references).
create or replace function public.check_party_default_account() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.default_account_id is not null and not exists (
    select 1 from chart_of_accounts where id = new.default_account_id and business_id = new.business_id
  ) then
    raise exception 'Default account does not belong to this business';
  end if;
  return new;
end $$;
create trigger vendors_check_default_account before insert or update on public.vendors for each row execute function public.check_party_default_account();
create trigger customers_check_default_account before insert or update on public.customers for each row execute function public.check_party_default_account();

-- 4. Compliance tasks may only be assigned to members of the business or CA firms with active access.
create or replace function public.check_task_assignee() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.assigned_user_id is not null and not exists (
    select 1 from business_members where business_id = new.business_id and user_id = new.assigned_user_id and status = 'active'
  ) then
    raise exception 'Tasks can only be assigned to members of this business';
  end if;
  if new.assigned_ca_firm_id is not null and not exists (
    select 1 from ca_client_access where business_id = new.business_id and ca_firm_id = new.assigned_ca_firm_id and status = 'active'
  ) then
    raise exception 'That CA firm does not have access to this business';
  end if;
  return new;
end $$;
create trigger compliance_tasks_check_assignee before insert or update on public.compliance_tasks for each row execute function public.check_task_assignee();
