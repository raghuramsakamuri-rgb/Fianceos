# Managed finance service extension — final report

*15 December 2026. Plan written before any code changed: [managed-service-plan.md](managed-service-plan.md).*

## 1. Existing functionality kept

Nothing was removed. Every earlier page, route and table still works:

- authentication and onboarding;
- documents and extraction review;
- double-entry accounting with approvals, reversal and reclassification;
- bank reconciliation;
- reports and CSV export;
- the AI assistant with its grounding guard;
- the compliance calendar;
- the CA portal and CA access controls;
- settings and the audit log;
- the Acme demo.

The 97 earlier tests still pass unchanged.

Three things changed visibly:

- **Navigation:** labels and grouping now differ by persona. "Compliance" is now "Tax & Compliance" and "CA Portal" is now "CA Review". Old URLs still work.
- **Period lock:** an entry dated inside a closed month can no longer be posted.
- **Demo reset:** it now also re-seeds the staff personas and the second fictional client.

## 2. New features

| Area | Where | Notes |
|---|---|---|
| FinanceOS staff | `src/lib/auth/staff.ts`, Service Operations → Team | Two roles: **admin** (scope "all", or "demo" for demo clients only) and **operator** (assigned clients only). The first admin comes from `PLATFORM_ADMIN_EMAILS`. Admins can disable staff, which removes their access immediately. |
| Clients and engagements | `/clients`, `/clients/new`, `/clients/[id]` | Each client has a plan, scope, responsibilities, operator and CA partner. Assigning a CA creates a review-level grant, which the owner can revoke. The owner is invited by email. |
| Onboarding | Client page | 11-item checklist; the GST item applies only to GST-registered clients. Requests can be linked to checklist items. |
| Field review | Document review | Each extracted field shows a confidence score, a status (needs review / unreviewed / corrected / confirmed) and its source file and extraction version. Operators also get a queue of uncertain fields across all their clients. |
| Requests and messages | `/requests` | Document, information and approval requests. The owner responds with text or a file; the team resolves, reopens or cancels. Each client has a message thread. |
| Monthly close | `/close` | 12 steps:<br>• 5 automatic checks, re-run live on every page load<br>• manual steps, signed off with a name and timestamp<br>• CA review, when the plan requires it<br>• close, which records a sha256 fingerprint of the trial balance, then locks the month<br>Reopening needs the manage capability and a reason. If the books changed after submission, the close is refused. |
| Tax | `/compliance` tabs, `/compliance/tax/[id]`, `/tax-rules` | • **Rules:** versioned. Only a reviewer at a partner CA firm (or at the client's CA firm, for client-scoped rules) can approve one, with a verification date and membership number. The person who drafted or submitted a rule cannot approve it.<br>• **Engine:** deterministic, in paise. It uses an approved rule or returns "Professional review required".<br>• **Records:** tax payments (verified by a second person) and TDS/TCS credits.<br>• **GST:** a summary built from ledger lines, with drill-down. |
| CA review | `/reviews/[id]`, CA Review desk | Each review is addressed to one firm. The reviewer can approve, reject or request changes. Comments are visible only to staff and the CA; the owner sees the status. |
| Dashboards | `/dashboard`, `/operations` | • Owner: a service status strip.<br>• Operator and admin: a portfolio view.<br>• CA: a review desk.<br>• Service Operations: queues, metrics, team, plans and the compliance template list (from config), plus the audit log. |
| Agents | `src/lib/agents/operations-agent.ts`, `src/lib/tax/engine.ts` | Two new agents, both deterministic: Finance Operations (exceptions) and Tax Preparation. The Document, Bookkeeping, Reconciliation and Analyst agents are unchanged. |
| Imports | Settings → Integrations | Tally trial balance and ledger list; Zoho Books trial balance and chart of accounts (CSV or XLSX). Each file is validated row by row and checked for balance, and the batch is recorded. **File import only:** no live connection, and nothing is posted. |
| Demo | Persona picker on the sign-in page | Four personas: owner, operator, CA and admin. The demo includes a fictional partner CA firm, an engagement, an open close, demo-only "approved" rules (labelled fictional), a draft estimate sent for review, a payment, a credit, requests, messages, and a second fictional client in onboarding. |

## 3. Migrations

`supabase/migrations/0005_managed_service.sql`. Apply it after 0001–0004.

**New tables:**

- `platform_staff`, `service_plans`, `service_engagements`, `onboarding_items`, `messages`
- `monthly_closes`, `close_tasks`, `review_requests`, `review_comments`
- `tax_rule_versions`, `tax_estimates`, `tax_payments`, `tds_credits`, `integration_imports`

Every new table has UUID keys, foreign keys, `updated_at` triggers and RLS.

**Changes to existing objects:**

- `businesses`: new columns `legal_name`, `industry` and `existing_software`.
- `ca_firms`: new column `is_partner`.
- `document_requests`: `ca_firm_id` becomes nullable, the status `responded` is added, and response and resolution columns are added. Its policies are rewritten.
- `agent_runs`: `tax` and `operations` are added as agents.
- `business_capabilities()`: replaced so that it includes staff.

**New triggers:**

- **Period lock:** refuses to post an entry dated in a closed month.
- **Review decisions:** only the addressed firm can decide a review, and only once.
- **Estimate approval:** an estimate can only be approved through a CA review, using an approved rule.

## 4. Environment variables

`PLATFORM_ADMIN_EMAILS` is new. It is server-only and holds a comma-separated list of emails; each listed user becomes an admin.

All the others are unchanged (see `.env.example`). In Supabase mode, the demo personas are created as plus-addresses of `DEMO_USER_EMAIL`.

## 5. Setup and deployment

The steps are unchanged; see the README.

- **Supabase:** apply 0005 after the earlier migrations.
- **Production:** set `PLATFORM_ADMIN_EMAILS`, then mark partner firms in the database:

  ```sql
  update ca_firms set is_partner = true where id = '…';
  ```

  There is deliberately no self-service toggle, because partner status is a contract decision.

## 6. Test results

`npm run check` passes: typecheck, lint, and **123 tests in 6 files**. `npm run build` passes.

**`tests/managed-service.test.ts`** (new, 14 tests) runs the 18-step acceptance flow through the real server actions. The users are an admin, two operators, two owners and two CA firms. The steps:

1. The admin creates the client.
2. The admin assigns an operator and a CA firm (the CA gets a review-level grant).
3. The owner signs up through the invitation and uploads an invoice.
4. The operator approves the extraction.
5. A draft entry is created; the test checks it balances to the paisa.
6. The operator posts it.
7. The vendor payment is recorded and the bank statement is imported.
8. A match is suggested and confirmed.
9. The close checklist's automatic steps turn green.
10. The P&L reflects the records.
11. Tax information is collected (a payment).
12. Without an approved rule, the estimate shows "Professional review required"; the CA cannot approve it and requests changes. The operator and the admin are refused when they try to approve the rule. The CA approves it.
13. The estimate is computed from that rule.
14. The other CA firm and the owner cannot decide the review; the assigned CA approves it.
15. The customer sees the approved status.
16. The close is refused before CA review, then the month is closed after it. A late entry is refused both when posted directly and when posted from a draft.
17. The audit log contains every step.
18. Rule approval is logged at platform level.

The isolation tests check that:

- an operator only reaches assigned clients;
- a CA never sees another firm's clients;
- an owner is confined to their own business and cannot act as staff;
- operators cannot create clients or change engagements;
- demo-scoped staff cannot reach real clients;
- a disabled operator loses access;
- imports never post entries.

**`tests/determinism.test.ts`** now also checks that the tax, close, operations and import modules (and their actions) cannot reach an LLM. It found that every action file imported the document AI agent through the shared action runner; the error classes were moved to `src/lib/errors.ts` to fix this.

**Browser check** in local mode, as each persona:

- **Owner:** dashboard and advance tax.
- **Operator:** portfolio dashboard, monthly close and imports.
- **CA:** review desk and the tax review workings.
- **Admin:** tax-rule library and service metrics.

Screenshots are in [docs/screenshots](screenshots/). Two things could not be clicked through in the browser pane, because it cannot answer `confirm()` dialogs: **Approve** on a review, and **Reset demo data**. The acceptance test covers both paths.

**Bugs found and fixed during verification:**

- A session cookie for a removed user looped between `/login` and `/dashboard`. The server now sends the user to `/login?expired=1`, which the proxy lets through.
- The local store crashed on data files written before the new tables existed. Missing tables now start empty.
- The close list showed a different percentage than the close page.
- The tax workings showed the raw key `annualised_books` instead of a readable label.
- Two count labels were not pluralised.

## 7. Limitations (honest)

- **Supabase SQL not executed.** Migration 0005 matches the services and the local-store tests, but it has not been run against a live Supabase project. Smoke-test RLS with real JWTs before any pilot.
- **Local store only partly protected.** Local mode has no RLS, so permissions there rely on the service layer, the period-lock guard in the store and the action checks.
- **No billing.** Plan fees are not configured, so there are no billing or revenue metrics.
- **Compliance templates come from config.** They live in the versioned file `src/config/compliance-rules.ts`; there is no database table or editor.
- **Imports do not post.** Tally and Zoho imports validate and record a file only. Applying an import as opening balances is not built.
- **Notifications are in-app only.** No email is sent for requests, reviews or close completion.
- **Tax coverage is partial.** The tax engine covers advance tax for domestic companies, firms/LLPs and individuals/HUFs. MAT/AMT, presumptive schemes, capital gains, loss set-off and the conditions for opting into a regime are not modelled, and each rule lists what it leaves out.
- **No filing or payment.** Nothing files a return, pays tax or submits to a government portal.

## 8. Needs professional validation before real clients

- **Every tax rule:** rates, surcharge thresholds, cess, instalment percentages and dates, interest (234B/234C) and the turnover condition. They ship as drafts marked "Awaiting professional review", and the demo approvals are fictional.
- **Compliance calendar dates** in `src/config/compliance-rules.ts`.
- **GST summary treatment:** ITC eligibility and blocked credits.
- **The default chart of accounts** and its posting rules for each client's industry.
- **Engagement responsibilities and exclusions:** the default wording describes the service legally.

## 9. Screenshots

[docs/screenshots](screenshots/):

| # | File | Shows |
|---|---|---|
| 1 | `01-owner-dashboard.jpg` | Owner dashboard with the service strip |
| 2 | `02-owner-advance-tax.jpg` | Owner's view of the advance-tax estimate |
| 3 | `03-operator-dashboard.jpg` | Operator portfolio |
| 4 | `04-monthly-close.jpg` | Monthly close |
| 5 | `05-imports.jpg` | Integrations and imports |
| 6 | `06-ca-review-desk.jpg` | CA review desk |
| 7 | `07-ca-tax-review.jpg` | CA tax review with workings |
| 8 | `08-tax-rules.jpg` | Tax-rule library |
| 9 | `09-service-operations.jpg` | Service metrics |

## 10. Remaining tasks (prioritised)

1. **Live database.** Run migrations 0001–0005 on a Supabase project and run an RLS smoke test as each persona, using real JWTs.
2. **Professional review of tax rules.** Have a partner CA review and approve the shipped rules and the compliance calendar.
3. **Transactions for multi-step writes.** Move posting, close and review decisions into Postgres functions so each runs in one transaction.
4. **Email delivery** for invitations, requests, reviews and close completion.
5. **Apply validated imports** as reviewed opening-balance entries, with a mapping step.
6. **Billing:** configure plan fees, then add billing metrics.
7. **Template editor:** build an admin editor for compliance templates and service-plan wording, with versioning.
8. **Shared rate limiting** (Redis) and error monitoring.
