-- FinanceOS — core schema
-- All primary keys are UUIDs; every tenant table carries business_id and is protected by
-- Row Level Security (see 0002_rls.sql). Money is numeric(18,2); dates are calendar dates.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- users (profile mirror of auth.users)
-- ---------------------------------------------------------------------------
create table public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  full_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, email, full_name)
  values (new.id, lower(new.email), nullif(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ---------------------------------------------------------------------------
-- businesses & membership
-- ---------------------------------------------------------------------------
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 200),
  business_type text not null,
  gstin text check (gstin is null or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  pan text check (pan is null or pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  business_email text not null,
  address text,
  state text,
  financial_year_start_month smallint not null default 4 check (financial_year_start_month between 1 and 12),
  currency text not null default 'INR',
  accounting_basis text not null default 'accrual' check (accounting_basis in ('accrual', 'cash')),
  is_demo boolean not null default false,
  created_by uuid not null references public.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index businesses_business_email_idx on public.businesses (lower(business_email));

create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  user_id uuid references public.users (id) on delete cascade,
  invited_email text,
  role text not null check (role in ('owner', 'admin', 'accountant', 'reviewer', 'viewer')),
  status text not null default 'active' check (status in ('active', 'invited')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (user_id is not null or invited_email is not null)
);
create unique index business_members_user_uq on public.business_members (business_id, user_id) where user_id is not null;
create unique index business_members_invite_uq on public.business_members (business_id, invited_email) where invited_email is not null;
create index business_members_user_idx on public.business_members (user_id);
create index business_members_invited_email_idx on public.business_members (invited_email);

-- The creator of a business becomes its owner atomically.
create or replace function public.handle_new_business() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.business_members (business_id, user_id, role, status)
  values (new.id, new.created_by, 'owner', 'active');
  return new;
end $$;

create trigger on_business_created
  after insert on public.businesses
  for each row execute function public.handle_new_business();

-- ---------------------------------------------------------------------------
-- CA firms
-- ---------------------------------------------------------------------------
create table public.ca_firms (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  firm_code text not null unique,
  registration_number text,
  email text not null,
  phone text,
  created_by uuid not null references public.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.ca_firm_members (
  id uuid primary key default gen_random_uuid(),
  ca_firm_id uuid not null references public.ca_firms (id) on delete cascade,
  user_id uuid references public.users (id) on delete cascade,
  invited_email text,
  role text not null check (role in ('firm_admin', 'accountant', 'reviewer')),
  status text not null default 'active' check (status in ('active', 'invited')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (user_id is not null or invited_email is not null)
);
create unique index ca_firm_members_user_uq on public.ca_firm_members (ca_firm_id, user_id) where user_id is not null;
create index ca_firm_members_user_idx on public.ca_firm_members (user_id);
create index ca_firm_members_invited_email_idx on public.ca_firm_members (invited_email);

create or replace function public.handle_new_firm() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.ca_firm_members (ca_firm_id, user_id, role, status)
  values (new.id, new.created_by, 'firm_admin', 'active');
  return new;
end $$;

create trigger on_firm_created
  after insert on public.ca_firms
  for each row execute function public.handle_new_firm();

-- Explicit, business-granted access for a CA firm.
create table public.ca_client_access (
  id uuid primary key default gen_random_uuid(),
  ca_firm_id uuid not null references public.ca_firms (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  access_level text not null check (access_level in ('full', 'review', 'read')),
  status text not null check (status in ('requested', 'active', 'revoked', 'declined')),
  requested_by uuid references public.users (id),
  granted_by uuid references public.users (id),
  granted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (ca_firm_id, business_id)
);
create index ca_client_access_business_idx on public.ca_client_access (business_id, status);

-- ---------------------------------------------------------------------------
-- parties & chart of accounts
-- ---------------------------------------------------------------------------
create table public.chart_of_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  code text not null,
  name text not null,
  type text not null check (type in ('asset', 'liability', 'equity', 'revenue', 'expense')),
  subtype text not null,
  category text check (category in ('revenue', 'cogs', 'marketing', 'salaries', 'rent', 'software', 'travel', 'office', 'taxes', 'other')),
  description text,
  is_system boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, code),
  unique (business_id, id)
);

create table public.vendors (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null,
  gstin text,
  email text,
  phone text,
  address text,
  state text,
  default_account_id uuid references public.chart_of_accounts (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index vendors_business_idx on public.vendors (business_id, name);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null,
  gstin text,
  email text,
  phone text,
  address text,
  state text,
  default_account_id uuid references public.chart_of_accounts (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index customers_business_idx on public.customers (business_id, name);

-- ---------------------------------------------------------------------------
-- compliance (declared before documents, which can reference a task)
-- ---------------------------------------------------------------------------
create table public.compliance_tasks (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  title text not null,
  description text,
  category text not null check (category in ('gst', 'tds', 'advance_tax', 'income_tax', 'roc', 'other')),
  form_name text,
  period_label text,
  due_date date not null,
  source text not null check (source in ('statutory_rule', 'manual')),
  rule_id text,
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'completed', 'not_applicable')),
  assigned_ca_firm_id uuid references public.ca_firms (id) on delete set null,
  assigned_user_id uuid references public.users (id) on delete set null,
  reminder_days_before int not null default 5 check (reminder_days_before between 0 and 60),
  completed_at timestamptz,
  completed_by uuid references public.users (id),
  created_by uuid not null references public.users (id),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index compliance_tasks_business_due_idx on public.compliance_tasks (business_id, status, due_date);
create unique index compliance_tasks_rule_period_uq on public.compliance_tasks (business_id, rule_id, period_label) where rule_id is not null;

create table public.document_requests (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  ca_firm_id uuid not null references public.ca_firms (id) on delete cascade,
  requested_by uuid not null references public.users (id),
  title text not null,
  description text,
  due_date date,
  status text not null default 'open' check (status in ('open', 'fulfilled', 'cancelled')),
  fulfilled_document_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index document_requests_business_idx on public.document_requests (business_id, status);
create index document_requests_firm_idx on public.document_requests (ca_firm_id, status);

-- ---------------------------------------------------------------------------
-- documents & extraction
-- ---------------------------------------------------------------------------
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  uploaded_by uuid not null references public.users (id),
  file_name text not null,
  mime_type text not null check (mime_type in (
    'application/pdf', 'image/png', 'image/jpeg', 'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 26214400),
  storage_path text not null unique,
  sha256 text not null,
  doc_type text not null check (doc_type in ('purchase_invoice', 'sales_invoice', 'receipt', 'credit_note', 'debit_note', 'bank_statement', 'other')),
  status text not null check (status in ('uploaded', 'processing', 'needs_review', 'approved', 'rejected', 'failed')),
  extraction_method text check (extraction_method in ('openai', 'heuristic', 'parser', 'manual')),
  overall_confidence numeric(4,3) check (overall_confidence between 0 and 1),
  error_message text,
  compliance_task_id uuid references public.compliance_tasks (id) on delete set null,
  document_request_id uuid references public.document_requests (id) on delete set null,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index documents_business_status_idx on public.documents (business_id, status, created_at desc);
create index documents_business_sha_idx on public.documents (business_id, sha256);

alter table public.document_requests
  add constraint document_requests_fulfilled_fk foreign key (fulfilled_document_id) references public.documents (id) on delete set null;

create table public.extracted_document_data (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  version int not null,
  agent text not null,
  model text,
  data jsonb not null,
  warnings jsonb not null default '[]'::jsonb,
  raw_text_excerpt text,
  is_current boolean not null default true,
  reviewed_by uuid references public.users (id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (document_id, version)
);
create index extracted_document_data_doc_idx on public.extracted_document_data (document_id) where is_current;

-- ---------------------------------------------------------------------------
-- ledger
-- ---------------------------------------------------------------------------
create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  entry_number int not null,
  entry_date date not null,
  description text not null check (length(description) > 0),
  status text not null default 'draft' check (status in ('draft', 'pending_approval', 'posted', 'rejected')),
  source_type text not null check (source_type in ('manual', 'document', 'bank', 'payment', 'opening', 'reclassification', 'reversal')),
  source_document_id uuid references public.documents (id) on delete set null,
  source_bank_transaction_id uuid,
  reversal_of_entry_id uuid references public.journal_entries (id),
  reversed_by_entry_id uuid references public.journal_entries (id),
  ai_suggested boolean not null default false,
  ai_confidence numeric(4,3),
  ai_rationale text,
  created_by uuid not null references public.users (id),
  approved_by uuid references public.users (id),
  posted_at timestamptz,
  rejected_reason text,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, entry_number)
);
create index journal_entries_business_date_idx on public.journal_entries (business_id, status, entry_date);
create index journal_entries_source_doc_idx on public.journal_entries (source_document_id);

create table public.journal_entry_lines (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  journal_entry_id uuid not null references public.journal_entries (id) on delete cascade,
  account_id uuid not null,
  debit numeric(18,2) not null default 0 check (debit >= 0),
  credit numeric(18,2) not null default 0 check (credit >= 0),
  description text,
  vendor_id uuid references public.vendors (id) on delete set null,
  customer_id uuid references public.customers (id) on delete set null,
  line_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not (debit > 0 and credit > 0)),
  check (debit > 0 or credit > 0),
  -- composite FK guarantees the account belongs to the same business (no cross-tenant posting)
  foreign key (business_id, account_id) references public.chart_of_accounts (business_id, id)
);
create index journal_entry_lines_entry_idx on public.journal_entry_lines (journal_entry_id);
create index journal_entry_lines_business_account_idx on public.journal_entry_lines (business_id, account_id);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  direction text not null check (direction in ('sales', 'purchase')),
  kind text not null default 'invoice' check (kind in ('invoice', 'credit_note', 'debit_note')),
  document_id uuid references public.documents (id) on delete set null,
  vendor_id uuid references public.vendors (id),
  customer_id uuid references public.customers (id),
  counterparty_name text not null,
  counterparty_gstin text,
  invoice_number text not null,
  invoice_date date not null,
  due_date date,
  place_of_supply text,
  subtotal numeric(18,2) not null,
  cgst numeric(18,2) not null default 0,
  sgst numeric(18,2) not null default 0,
  igst numeric(18,2) not null default 0,
  total_tax numeric(18,2) not null default 0,
  total numeric(18,2) not null check (total >= 0),
  amount_paid numeric(18,2) not null default 0 check (amount_paid >= 0),
  status text not null check (status in ('unpaid', 'partially_paid', 'paid', 'cancelled')),
  line_items jsonb not null default '[]'::jsonb,
  journal_entry_id uuid references public.journal_entries (id),
  notes text,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (amount_paid <= total),
  check ((direction = 'sales' and customer_id is not null) or (direction = 'purchase' and vendor_id is not null))
);
create unique index invoices_unique_number on public.invoices (business_id, direction, invoice_number, coalesce(vendor_id, customer_id));
create index invoices_open_idx on public.invoices (business_id, direction, status, due_date);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  payment_date date not null,
  amount numeric(18,2) not null check (amount > 0),
  method text,
  reference text,
  bank_transaction_id uuid,
  journal_entry_id uuid references public.journal_entries (id),
  created_by uuid not null references public.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payments_invoice_idx on public.payments (invoice_id);

-- ---------------------------------------------------------------------------
-- banking & reconciliation
-- ---------------------------------------------------------------------------
create table public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null,
  bank_name text,
  account_number_masked text check (account_number_masked is null or account_number_masked ~ '^X+[0-9]{4}$'),
  ifsc text,
  ledger_account_id uuid not null,
  opening_balance numeric(18,2) not null default 0,
  opening_balance_date date,
  currency text not null default 'INR',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (business_id, ledger_account_id) references public.chart_of_accounts (business_id, id)
);

create table public.bank_transactions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  bank_account_id uuid not null references public.bank_accounts (id) on delete cascade,
  document_id uuid references public.documents (id) on delete set null,
  import_batch_id uuid,
  txn_date date not null,
  description text not null,
  reference text,
  debit numeric(18,2) not null default 0 check (debit >= 0),
  credit numeric(18,2) not null default 0 check (credit >= 0),
  balance numeric(18,2),
  status text not null default 'unmatched' check (status in ('unmatched', 'matched', 'excluded')),
  dedupe_hash text not null,
  possible_duplicate_of uuid references public.bank_transactions (id) on delete set null,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((debit > 0) <> (credit > 0)),
  unique (bank_account_id, dedupe_hash)
);
create index bank_transactions_account_date_idx on public.bank_transactions (bank_account_id, txn_date);
create index bank_transactions_business_status_idx on public.bank_transactions (business_id, status);

alter table public.journal_entries
  add constraint journal_entries_bank_txn_fk foreign key (source_bank_transaction_id) references public.bank_transactions (id) on delete set null;
alter table public.payments
  add constraint payments_bank_txn_fk foreign key (bank_transaction_id) references public.bank_transactions (id) on delete set null;

create table public.reconciliation_matches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  bank_transaction_id uuid not null references public.bank_transactions (id) on delete cascade,
  journal_entry_id uuid not null references public.journal_entries (id) on delete cascade,
  match_type text not null check (match_type in ('rule', 'ai_suggested', 'manual', 'created')),
  score int not null check (score between 0 and 100),
  status text not null check (status in ('suggested', 'confirmed', 'rejected')),
  reasons jsonb not null default '[]'::jsonb,
  created_by uuid references public.users (id),
  confirmed_by uuid references public.users (id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- A bank transaction / journal entry can be in at most one CONFIRMED match.
create unique index reconciliation_one_confirmed_per_txn on public.reconciliation_matches (bank_transaction_id) where status = 'confirmed';
create unique index reconciliation_one_confirmed_per_entry on public.reconciliation_matches (journal_entry_id) where status = 'confirmed';
create index reconciliation_matches_business_idx on public.reconciliation_matches (business_id, status);

-- ---------------------------------------------------------------------------
-- audit, notifications, agent telemetry
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses (id) on delete cascade,
  actor_id uuid references public.users (id),
  actor_type text not null check (actor_type in ('user', 'agent', 'system')),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  summary text not null,
  before jsonb,
  after jsonb,
  metadata jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_business_created_idx on public.audit_logs (business_id, created_at desc);
create index audit_logs_entity_idx on public.audit_logs (entity_type, entity_id);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  business_id uuid references public.businesses (id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  link text,
  dedupe_key text unique,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, read_at, created_at desc);

create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  agent text not null check (agent in ('document', 'accounting', 'reconciliation', 'analyst', 'compliance')),
  status text not null check (status in ('succeeded', 'failed', 'fallback')),
  model text,
  input_summary text not null,
  output jsonb,
  confidence numeric(4,3),
  error text,
  duration_ms int not null,
  created_by uuid references public.users (id),
  created_at timestamptz not null default now()
);
create index agent_runs_business_idx on public.agent_runs (business_id, created_at desc);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array[
    'users', 'businesses', 'business_members', 'ca_firms', 'ca_firm_members', 'ca_client_access',
    'chart_of_accounts', 'vendors', 'customers', 'compliance_tasks', 'document_requests', 'documents',
    'extracted_document_data', 'journal_entries', 'journal_entry_lines', 'invoices', 'payments',
    'bank_accounts', 'bank_transactions', 'reconciliation_matches'
  ] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;
