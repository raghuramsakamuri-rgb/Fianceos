-- FinanceOS — accounting integrity (enforced in the database) and document storage.

-- ---------------------------------------------------------------------------
-- 1. A journal entry can only become 'posted' if it balances, has ≥ 2 lines and the
--    acting user has the 'approve' capability.
-- ---------------------------------------------------------------------------
create or replace function public.enforce_journal_posting() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  dr numeric(18,2);
  cr numeric(18,2);
  n int;
begin
  if new.status = 'posted' and (tg_op = 'INSERT' or old.status is distinct from 'posted') then
    select coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*)
      into dr, cr, n
      from journal_entry_lines where journal_entry_id = new.id;
    if n < 2 then
      raise exception 'Journal entry % has fewer than two lines and cannot be posted', new.entry_number;
    end if;
    if dr <> cr or dr = 0 then
      raise exception 'Journal entry % is not balanced (debits %, credits %)', new.entry_number, dr, cr;
    end if;
    if auth.uid() is not null and not public.has_cap(new.business_id, 'approve') then
      raise exception 'Posting journal entries requires approval rights';
    end if;
    new.posted_at := coalesce(new.posted_at, now());
  end if;
  return new;
end $$;

create trigger journal_entries_enforce_posting
  before insert or update of status on public.journal_entries
  for each row execute function public.enforce_journal_posting();

-- ---------------------------------------------------------------------------
-- 2. Posted entries are immutable. The only permitted change is linking the reversal
--    entry. Corrections are made with reversal / reclassification entries.
--    (Demo businesses may be deleted wholesale to reset sample data.)
-- ---------------------------------------------------------------------------
create or replace function public.protect_posted_entries() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'posted' and exists (select 1 from businesses b where b.id = old.business_id and not b.is_demo) then
      raise exception 'Posted journal entries cannot be deleted';
    end if;
    return old;
  end if;
  if old.status = 'posted' then
    if (new.entry_date, new.description, new.status, new.business_id, new.entry_number)
       is distinct from (old.entry_date, old.description, old.status, old.business_id, old.entry_number) then
      raise exception 'Posted journal entries are immutable; reverse or reclassify instead';
    end if;
  end if;
  return new;
end $$;

create trigger journal_entries_protect_posted
  before update or delete on public.journal_entries
  for each row execute function public.protect_posted_entries();

create or replace function public.protect_posted_lines() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  st text;
  demo boolean;
begin
  select je.status, b.is_demo into st, demo
    from journal_entries je join businesses b on b.id = je.business_id
    where je.id = coalesce(new.journal_entry_id, old.journal_entry_id);
  if st = 'posted' and not coalesce(demo, false) then
    raise exception 'Lines of a posted journal entry cannot be changed';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger journal_lines_protect_posted
  before insert or update or delete on public.journal_entry_lines
  for each row execute function public.protect_posted_lines();

-- ---------------------------------------------------------------------------
-- 3. Ledger lines must point at an account of the same business (composite FK does the
--    work); vendors/customers on a line must also belong to that business.
-- ---------------------------------------------------------------------------
create or replace function public.check_line_parties() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.vendor_id is not null and not exists (select 1 from vendors where id = new.vendor_id and business_id = new.business_id) then
    raise exception 'Vendor does not belong to this business';
  end if;
  if new.customer_id is not null and not exists (select 1 from customers where id = new.customer_id and business_id = new.business_id) then
    raise exception 'Customer does not belong to this business';
  end if;
  if not exists (select 1 from journal_entries where id = new.journal_entry_id and business_id = new.business_id) then
    raise exception 'Line business does not match its journal entry';
  end if;
  return new;
end $$;

create trigger journal_lines_check_parties
  before insert or update on public.journal_entry_lines
  for each row execute function public.check_line_parties();

-- ---------------------------------------------------------------------------
-- 4. Private document storage. Objects live at "<business_id>/<document_id>/<file>";
--    access follows the same capabilities as the documents table.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'documents', 'documents', false, 26214400,
  array['application/pdf', 'image/png', 'image/jpeg', 'text/csv',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
)
on conflict (id) do nothing;

create policy documents_storage_select on storage.objects for select
  using (bucket_id = 'documents' and public.has_cap(public.try_uuid((storage.foldername(name))[1]), 'view'));
create policy documents_storage_insert on storage.objects for insert
  with check (bucket_id = 'documents' and public.has_cap(public.try_uuid((storage.foldername(name))[1]), 'upload'));
create policy documents_storage_delete on storage.objects for delete
  using (bucket_id = 'documents' and public.has_cap(public.try_uuid((storage.foldername(name))[1]), 'edit'));
