# FinanceOS — your AI-powered finance department

An AI-native accounting and financial-visibility platform for Indian SMEs and their CA firms. This MVP is a working product: it has double-entry bookkeeping, document extraction with human approval, bank reconciliation, financial statements, a grounded AI finance assistant, a compliance tracker, and a multi-client CA portal.

> **Two run modes, clearly labelled in the UI**
> - **Local mode** (default, zero setup): an embedded JSON store, local password auth and local file storage. Use it for development and demos.
> - **Supabase mode** (production): Postgres with Row Level Security, Supabase Auth and private Storage. It switches on automatically when Supabase env vars are present.
>
> AI features run in **rule-based mode** until `OPENAI_API_KEY` is set, and the sidebar shows which mode is active. Nothing pretends to be connected when it isn't.

---

## Quick start (local mode, about 2 minutes)

```bash
npm install
npm run dev
```

Open http://localhost:3000, pick a persona (business owner, FinanceOS operator, CA reviewer or FinanceOS admin) and click **Explore the demo company**, or create an account.

```bash
npm run check   # typecheck + lint + 123 unit, integration, architecture, QA and acceptance tests
npm run build   # production build
```

---

## Completed features

| Area | What works |
|---|---|
| **Auth & onboarding** | Email/password sign-up, login, logout, forgot/reset password, protected routes (proxy + server checks). Onboarding captures business name, type, GSTIN (checksum-validated), PAN (must match the GSTIN), email, address, state, financial year, currency and accounting basis. CA firms can onboard as a firm instead. |
| **Dashboard** | Revenue, expenses, net profit (each with a prior-period delta), cash balance, receivables and payables (with overdue amounts), monthly revenue-vs-expenses chart (with table view), expense breakdown, recent transactions and documents, pending approvals, reconciliation status (statement vs ledger), and upcoming compliance. Date filters: this month, last month, last 3 months, this FY, last FY, custom. Every figure comes from posted journal entries. |
| **Document centre** | Drag-and-drop upload of PDF, PNG, JPG, CSV and XLSX. Files are checked by magic bytes and size, and exact duplicates are detected. Storage is private. The Document Agent classifies and extracts each field with a confidence score. Deterministic validation checks totals, the CGST/SGST/IGST split, GSTIN checksums, dates and intra- vs inter-state tax. Reviewers can edit fields (each save is versioned), edit line items, preview the balanced journal entry live, then approve and post, send the entry for review, reject, or re-process. CA document requests appear here and can be fulfilled by uploading. Documents can be linked to compliance tasks. |
| **Accounting** | GST-ready Indian chart of accounts. Journal entries get permanent numbers (JE-0001…) and move through draft → pending approval → posted / rejected. Unbalanced entries can never be posted (checked in the service **and** by a Postgres trigger). Posted entries are immutable; corrections are made by reversal or reclassification entries. The module also includes: general ledger with running balance, AR/AP with aging and "record payment" (posts the entry and updates the invoice), vendors and customers with default accounts, manual recategorisation, and a per-entry audit trail. |
| **Bank reconciliation** | CSV/XLSX statement import (HDFC/ICICI/SBI/Axis/Kotak and generic layouts; Dr/Cr or split columns; Indian number and date formats) with fingerprint de-duplication on re-import. A **deterministic matching engine** scores each candidate on exact amount, date proximity, reference/UTR and description similarity. Matches are only *suggested*: reviewers match, reject, bulk-confirm high-confidence matches, match manually, create the missing transaction (against an account or as a payment on an open invoice, including part-payments), or exclude a line. The page also shows possible duplicates, near-miss discrepancies, unmatched ledger entries, progress, and the statement-vs-ledger difference. |
| **Reports** | Profit & loss (vs previous period or same period last year, with monthly chart and margins), balance sheet (with an explicit **Assets = Liabilities + Equity** check and prior-FY column), cash flow (direct method, ties out), expense report (by category, vendor and account), revenue report (by customer, monthly), AR and AP aging, and trial balance. All export to CSV (with formula-injection protection) and have print-friendly layouts. |
| **AI finance assistant** | Chat with suggested prompts. Nine deterministic tools (P&L, spend by category, largest expenses, revenue, receivables, payables, cash position, profit trend, attention items) compute every number. Each answer shows its calculation steps, source tables and links to the referenced records. With OpenAI enabled the model only chooses tools and words the answer, and a **grounding guard** discards any answer containing an amount the tools did not produce. Answers are tenant-scoped and rate-limited. |
| **Compliance centre** | **Configurable rule set** (`src/config/compliance-rules.ts`): GSTR-1, GSTR-3B, TDS deposit (with the 30 April rule for March), quarterly TDS returns, advance-tax instalments, tax audit, ITR, GSTR-9, AOC-4 and MGT-7. Tasks generated from rules are labelled **Statutory** and carry a "verify extensions on the official portal" notice; manual reminders are labelled separately. Tasks can be assigned to a CA firm or teammate, have a status and a reminder window, and get in-app reminders and overdue alerts. Compliance Agent findings flag missing bank statements, large unsupported payments, input tax credit at risk from missing vendor GSTINs, and untracked GST months. **No filing is performed.** |
| **CA portal** | Create a firm (with a shareable firm code), invite team members as Firm Admin, Accountant or Reviewer, and request client access by business email (no account enumeration). Clients grant, approve, decline, re-level or revoke access in Settings. The multi-client dashboard shows pending documents and entries, reconciliation %, compliance status, FY revenue and profit, and last activity per client. A cross-client review queue lets the firm approve or reject entries. The firm can send document requests and open any client's workspace, with an "acting as CA" banner. |
| **Settings** | Business profile, team and roles (with an invite flow), CA access, bank accounts (opening balance posted as an opening entry), integration status, and the full append-only audit log. |
| **Notifications** | In-app bell for documents ready for review, entries awaiting approval, CA requests and grants, document requests, and compliance reminders/overdues (each de-duplicated). |
| **Demo mode** | "Acme Commerce Pvt. Ltd." with **synthetic** data: 30 posted transactions, 15 invoices, 5 vendors, 8 customers, 3 months of activity, 10 bank transactions (3 unmatched), 3 pending compliance tasks, 2 real PDF invoices awaiting review (run through the real extraction pipeline), 1 AI-suggested entry awaiting approval, and a demo CA firm with access. A banner marks it as synthetic and it can be reset in one click. Sample files for trying uploads are available on the Documents page. |

## Managed finance service

FinanceOS also runs as a managed service: a FinanceOS operator keeps each client's books, a partner CA reviews the work, and the owner sees the status. Full report: **[docs/managed-service-report.md](docs/managed-service-report.md)**.

| Area | What works |
|---|---|
| **Staff & clients** | FinanceOS admins (all clients, or demo-only) and operators (assigned clients only). Admins create a client with a plan, scope, operator and CA partner, and invite the owner. An 11-item onboarding checklist per client. |
| **Requests & messages** | Operators and CAs request documents, information or approvals; owners respond with text or a file; the team resolves or reopens. A shared message thread per client. |
| **Monthly close** | A 12-step checklist per month: automatic checks run live against the records, manual steps are signed off, CA review when the plan requires it, then the month is locked (no entry dated in it can be posted — enforced in the service, local store and a Postgres trigger). |
| **Tax** | Versioned tax rules that ship **unapproved**; only a reviewer at a partner CA firm can approve one (with a verification date and membership number, never the person who drafted it). The deterministic engine prepares advance-tax estimates in paise from an approved rule only; otherwise it shows **Professional review required**. Tax payments and TDS/TCS credits are recorded and verified, never paid. GST summary from the ledger. |
| **CA review** | Review requests for closes and tax estimates, addressed to one firm. Approve, reject or request changes, with comments and history. |
| **Dashboards** | Owner (service status strip), operator and admin portfolio, CA review desk, Service Operations (queues, metrics, team, plans, audit). |
| **Imports** | Tally and Zoho Books **file imports only** (trial balance, ledger list, chart of accounts as CSV/XLSX): validated and recorded, never posted. No live connection. |

### Roles and permissions

Capabilities are enforced in every server action and route handler, and again by Postgres RLS:

| Role | view | upload | edit | approve | manage |
|---|:-:|:-:|:-:|:-:|:-:|
| Business Owner / Admin | ✓ | ✓ | ✓ | ✓ | ✓ |
| Accountant | ✓ | ✓ | ✓ | ✓ | |
| Reviewer | ✓ | | | ✓ | |
| Viewer | ✓ | | | | |
| FinanceOS admin | ✓ | ✓ | ✓ | ✓ | ✓ (every client; demo-scoped admins: demo clients only) |
| FinanceOS operator | ✓ | ✓ | ✓ | ✓ | (assigned clients only, while the engagement is not ended) |
| CA firm member | firm role (Firm Admin/Accountant: view·upload·edit·approve; Reviewer: view·approve) **∩** the access level the business granted (full / review / read) |||||

### The accounting rule

> Never use an LLM to calculate financial statements or post accounting entries. Use deterministic accounting logic. Every journal entry must balance, and every financial number must be traceable to its underlying records.

How this is enforced (balance checked at the service, the database trigger and the local store; an import-graph test that keeps LLMs out of every calculating module; a strict number guard on the assistant; click-through drill-down from every figure to its lines) is described in **[docs/accounting-principles.md](docs/accounting-principles.md)**.

### AI agents (`src/lib/agents`)

| Agent | Input → output | Guardrails |
|---|---|---|
| **Document** | file → per-field `{value, confidence}` JSON (OpenAI Structured Outputs, strict schema), or a parsed bank statement | Zod-validated output; deterministic validation; AI and rule parser cross-checked; missing values stay null; a human always approves |
| **Accounting** | transaction text → one account from *this business's* chart, with confidence and rationale | vendor default → posting history → keyword rules → LLM (limited to the business's own codes, confidence capped at 0.75); debit/credit structure always comes from deterministic posting rules |
| **Reconciliation** | bank lines + ledger → scored match suggestions | deterministic; never auto-confirms |
| **Finance Analyst** | question → answer + calculations + sources | numbers only from tools; grounding guard; tenant-scoped |
| **Compliance** | business data → findings with severity and fix links | deterministic; never files anything or marks tasks complete |
| **Finance Operations** | all assigned clients → exceptions (failed or stale documents, duplicate bank lines, overdue tasks and requests, unclosed months, CA change requests) | deterministic; reports only, changes nothing |
| **Tax Preparation** | inputs + approved rule version → advance-tax workings, or "Professional review required" | deterministic engine in paise; never uses an unapproved rule; output is a draft until a CA approves it |

Every agent run is logged to `agent_runs` (status, model, duration, confidence, errors).

---

## Project structure

```
src/
  app/
    (auth)/            login, signup, forgot-password, reset-password
    (app)/             authenticated shell: dashboard, documents, accounting, reconciliation,
                       reports, assistant, compliance, ca-portal, settings
    onboarding/        business / CA-firm onboarding
    actions/           server actions (zod-validated, permission-checked, audited)
    api/               documents upload + file serving, assistant, report export, samples
    auth/callback/     Supabase email-link callback
  proxy.ts             session refresh + optimistic redirects + security headers
  lib/
    db/                schema types, Store interface, local store, Supabase store (RLS)
    auth/              sessions, permissions, business context (tenant scoping)
    accounting/        pure double-entry engine, GST posting rules, chart of accounts
    reconciliation/    deterministic matching engine
    agents/            document, accounting, analyst (+ finance tools), compliance; OpenAI wrapper
    parsing/           PDF text, CSV/XLSX, bank statements, invoice heuristics
    services/          business logic per module (all tenant-scoped, audited)
    demo/              synthetic seed + demo session
  config/compliance-rules.ts   configurable statutory deadline rules
  components/          design system (shadcn/Base UI + FinanceOS primitives, charts, shell)
supabase/migrations/   0001 schema · 0002 RLS · 0003 integrity triggers + storage
tests/                 engine, parsing and rules unit tests; seeded integration and isolation tests
```

**Architecture:** a modular monolith. All business logic talks to a small `Store` interface, implemented twice: the Supabase store (using the **user's JWT**, so RLS applies) and the local store. Joins happen in TypeScript, so both backends behave identically and the tests exercise the real services. Money is computed in integer paise. Dates are calendar dates. The Indian FY is configurable per business.

---

## Database

Migrations live in `supabase/migrations`:

- **0001_schema.sql**: 24 tables, including all the required ones (`users`, `businesses`, `business_members`, `ca_firms`, `ca_firm_members`, `ca_client_access`, `documents`, `extracted_document_data`, `vendors`, `customers`, `chart_of_accounts`, `journal_entries`, `journal_entry_lines`, `bank_accounts`, `bank_transactions`, `reconciliation_matches`, `compliance_tasks`, `audit_logs`, `notifications`) plus `invoices`, `payments`, `document_requests` and `agent_runs`. All keys are UUIDs, with foreign keys (composite FKs stop a ledger line pointing at another tenant's account), check constraints, indexes, `created_at`/`updated_at` triggers, an auth-user mirror trigger, and owner/firm-admin membership triggers.
- **0002_rls.sql**: RLS enabled **and forced** on every table. Security-definer helpers `business_capabilities(bid)`, `has_cap`, `has_any_cap` and `is_firm_member` mirror the TypeScript permission model, including CA access-level intersection. `audit_logs` is append-only (no update/delete policies). Notifications are visible only to their recipient.
- **0005_managed_service.sql**: FinanceOS staff, plans, engagements, onboarding items, messages, monthly closes and close tasks, review requests and comments, tax rule versions, tax estimates, tax payments, TDS/TCS credits and import batches, all with RLS. `business_capabilities()` now includes staff access. Triggers enforce the period lock, that only the addressed CA firm decides a review, and that an estimate can only be approved through a CA review using an approved rule.
- **0003_integrity_and_storage.sql**: triggers that refuse to post an unbalanced entry or one with fewer than two lines, require the approve capability to post, make posted entries and their lines immutable, and check that a line's vendor or customer belongs to its business. It also creates the private `documents` bucket (MIME and size limits) with storage policies keyed on the `<business_id>/…` path prefix.
- **0006_api_role_grants.sql**: table privileges for the API roles (`authenticated` and `service_role` get SELECT/INSERT/UPDATE/DELETE; `anon` gets none). Newer Supabase projects no longer grant these by default; without them every query fails with "permission denied". RLS still decides which rows each user sees.
- **0007_backfill_user_profiles.sql**: creates the `public.users` row for any login account that existed before the migrations ran (the sign-up trigger never fired for it). Idempotent.

---

## Supabase setup

1. Create a Supabase project. Under **Authentication → URL configuration**, set the Site URL to your app URL and add `https://<your-app>/auth/callback` as a redirect URL.
2. Apply the migrations in order. Either use the SQL editor (paste 0001 → 0002 → 0003 → 0004 → 0005 → 0006 → 0007), or the CLI:

   ```bash
   supabase link --project-ref <ref>
   ```

   ```bash
   supabase db push
   ```

3. Copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` (server-only).
4. Optional demo: set `DEMO_USER_EMAIL` and a strong `DEMO_USER_PASSWORD`. The first click on **Explore the demo company** creates that user and seeds the synthetic workspace.
5. Restart `npm run dev`. The sidebar badge should read **Supabase**.

## Deployment (Vercel)

1. Push the repo and import it in Vercel (framework: Next.js; build command: `npm run build`).
2. Add the environment variables from `.env.example` for Production (and Preview), including `NEXT_PUBLIC_APP_URL`.
3. Set `MAX_UPLOAD_MB=4`, because Vercel serverless functions accept request bodies up to 4.5 MB.
4. Deploy, then add the production `/auth/callback` URL in Supabase.

> Don't run production in Local mode. On Vercel the local store sits in `/tmp`, so it is ephemeral and per-instance.

---

## Environment variables

See `.env.example`. **Required for production:** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL`. **Optional:** `PLATFORM_ADMIN_EMAILS` (bootstraps the first FinanceOS admin), `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_VISION_MODEL`, `DEMO_USER_EMAIL`, `DEMO_USER_PASSWORD`, `MAX_UPLOAD_MB`, `SUPABASE_STORAGE_BUCKET`. **Local mode only:** `SESSION_SECRET`, `LOCAL_DATA_DIR`.

---

## Security

- Server-side authentication and authorisation on every page, action and route, with Postgres RLS as a second, independent layer. The proxy only does optimistic redirects.
- Tenant isolation: every query is scoped to the active business, client-supplied IDs are re-checked, and composite FKs and triggers enforce it at the database level. Covered by integration tests.
- Zod validation for every input. Uploads are checked by magic bytes, extension and size, file names are sanitised, and path traversal is blocked. Files are served only through an authorised route (`no-store`, sandbox CSP for non-PDFs).
- Rate limits on login, sign-up, password reset, demo, uploads and the assistant. Generic error messages are returned to users; details are logged server-side.
- Security headers (X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy) and httpOnly, SameSite cookies.
- Audit trail for posting, approvals, rejections, reversals, reclassifications, document actions, reconciliation, payments, CA access, membership, exports and settings.
- Data minimisation: only the last 4 digits of bank account numbers are stored. All demo data is synthetic.

## Assumptions and defaults

- Accrual-basis, GST-registered SME; the Indian FY (April–March) is the default and configurable.
- Approving a document creates the invoice and journal entry. **Approve & post** posts immediately (approvers only); **send for review** leaves the entry pending for a reviewer or CA.
- Round-off differences of up to ₹1 are booked automatically. Anything larger blocks approval.
- Bank opening balances are posted as opening entries against retained earnings.
- Statutory dates are derived from standard rules; government extensions are not tracked.
- Monthly GST filers are assumed; QRMP staggered dates are not modelled.
- Invitations are accepted automatically when the invitee signs up or logs in with the invited email. No email provider is wired in yet.

## Known limitations

- **OCR** for photos and scanned PDFs requires OpenAI. In rule-based mode these documents open for manual entry, side by side with the preview.
- **Rule-based extraction** is tuned for text-layer GST invoices in common layouts. Unusual layouts drop to lower confidence and are flagged for review.
- The **local mode** store is a single JSON file. It is not concurrent-safe or scalable, and has no RLS (the service-layer checks still apply). It is meant for development and demos only.
- **Rate limiting** is in-memory and per instance; use Upstash/Redis in production.
- Uploads go through the app server, which is subject to Vercel's 4.5 MB body limit. Signed direct-to-storage uploads are the next step.
- Supabase-mode writes made of several statements (entry, then lines, then status) are not wrapped in a single database transaction. The posting trigger guarantees an unbalanced entry can never be posted, but a failure mid-sequence can leave a draft behind. Moving posting into a Postgres function (RPC) is recommended.
- Single currency (INR). No inventory valuation, depreciation schedules, payroll or e-invoicing (IRN) yet.
- **Tax rules** ship as unapproved drafts. Every rate, threshold and instalment must be verified by an authorised tax professional before a client sees an estimate. The demo's "approved" rules are fictional and scoped to the demo business.
- **Service plan fees** are not configured, so no billing or revenue metrics are shown.
- **Tally / Zoho** are file imports that validate and record only; nothing is posted from an imported file and there is no live connection.
- The Supabase SQL has been written to match the services and the local-store tests, but has not yet been executed against a live Supabase project in this environment. Run the migrations and smoke-test before onboarding pilots.

## Remaining integrations (roadmap)

1. Email delivery (Resend/SES) for invitations, reminders and CA requests.
2. Bank feeds via Account Aggregator (Sahamati) or bank APIs, replacing CSV uploads.
3. GSTN: GSTR-2B download for ITC reconciliation, and an e-invoice (IRN) lookup.
4. Signed direct uploads to Supabase Storage, and background job processing for large batches.
5. Shared rate limiting (Upstash Redis), error monitoring (Sentry) and product analytics.
6. Applying validated Tally / Zoho imports as opening balances (with review), payroll and TDS computation modules.
