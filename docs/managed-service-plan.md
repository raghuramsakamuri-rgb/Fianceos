# Managed finance service extension — inventory and plan

Written before any code was changed for the managed-service extension.

## 1. What already exists (kept as is)

| Area | State before this work | Real or mock |
|---|---|---|
| Auth, sessions, onboarding | Local scrypt + JWT cookie, or Supabase Auth; business and CA-firm onboarding | Real |
| Tenant model | `businesses`, `business_members` (owner/admin/accountant/reviewer/viewer), CA firms with business-granted access levels | Real, enforced in services and RLS |
| Documents | Upload (PDF/JPG/PNG/CSV/XLSX), magic-byte checks, duplicate detection, Document Agent with per-field value + confidence, versioned reviewer edits, approval creating invoice + journal entry | Real (rule-based extraction without an OpenAI key) |
| Accounting | Double-entry engine in paise, GST posting rules, draft → pending approval → posted / rejected, reversal and reclassification, ledger, trial balance, AR/AP, payments | Real, balance enforced in service, local store and Postgres trigger |
| Reconciliation | CSV/XLSX statement import, deterministic scoring, suggested/confirmed/rejected matches, duplicates, discrepancies, create-from-bank | Real |
| Reports | P&L, balance sheet, cash flow, expenses, revenue, aging, trial balance, CSV export | Real |
| Compliance | Configurable statutory rule calendar, tasks, reminders | Real (dates are rule-based and labelled "verify on the portal") |
| CA portal | Firm, members, access requests, multi-client summary, entry review queue, document requests | Real |
| Assistant | Deterministic finance tools + grounding guard | Real |
| Demo | Acme Commerce Pvt. Ltd., synthetic | Synthetic, labelled |

**Missing for a managed service:** FinanceOS staff (admin/operator), client engagements and plans, onboarding checklist, operator queues across clients, monthly close, CA review records for closes and tax work, tax information collection, a tax engine with versioned and professionally approved rules, tax payments and TDS/TCS tracking, client requests that need a response, team messages, role-specific dashboards, import adapters for Tally/Zoho exports.

## 2. Plan (in the order requested)

1. **Data model** — new tables: `platform_staff`, `service_plans`, `service_engagements`, `onboarding_items`, `messages`, `monthly_closes`, `close_tasks`, `review_requests`, `review_comments`, `tax_rule_versions`, `tax_estimates`, `tax_payments`, `tds_credits`, `integration_imports` (a `compliance_templates` table was planned but dropped: templates stay in the versioned config file `src/config/compliance-rules.ts`). Extend `businesses` (legal name, industry, existing software), `ca_firms` (`is_partner`) and `document_requests` (requests from operators, typed requests, client responses). Migration `0005_managed_service.sql` with RLS.
2. **Access** — FinanceOS admin (all client businesses) and operator (assigned clients only) become a third access path next to members and CA firms, in TypeScript and in `business_capabilities()`. CA partners are assigned through the engagement, which creates a `review`-level grant the owner can see and revoke. Demo staff are scoped to demo businesses only.
3. **Clients** — `/clients` list, create-client flow (business, engagement, plan, scope, operator, CA partner, owner invite), client page with profile, engagement, onboarding checklist, users and service status.
4. **Documents** — per-field review status (needs review / unreviewed / confirmed / corrected) derived from the extraction versions, source reference on every field, and a cross-client operator queue of documents with uncertain fields.
5. **Monthly close** — 12-step checklist per client and month, deterministic auto-checks, manual sign-offs, CA review, and a period lock: entries dated in a closed month cannot be posted.
6. **Tax** — pure deterministic tax engine (`src/lib/tax`), versioned rule configurations that cannot be used until a CA partner approves them (the drafter cannot approve their own), advance-tax estimates with missing information, assumptions, instalment position and rule version, tax payments and TDS/TCS records, GST summary from the ledger, CA review with comments.
7. **Portals and dashboards** — owner, operator, CA and admin dashboards from real records; customer "Your service" and requests pages; CA review workspace with history; Service Operations (queues, metrics, staff, plans, templates, tax rules, audit log).
8. **Agents** — Finance Operations Agent and Tax Preparation Agent, both deterministic; the bookkeeping, reconciliation and analyst agents are kept.
9. **QA** — an end-to-end test of the 18-step acceptance flow across two businesses and two CA firms, isolation tests, migrations, screenshots and the final report.

## 3. Breaking changes

- `document_requests.ca_firm_id` becomes nullable (operators can raise requests); a new `responded` status is added.
- Posting an entry dated inside a **closed** month is now refused. Corrections go into an open month, or an admin reopens the month (logged with a reason).
- `business_capabilities()` in Postgres is replaced to include FinanceOS staff access. Migration 0005 must be applied after 0001–0004.
- Navigation labels change ("Compliance" → "Tax & Compliance", "CA Portal" → "CA Review"); all existing URLs keep working.
- The demo now seeds staff personas and a second fictional client; "Reset demo data" reseeds all of them.

No routes, tables or working features are removed.
