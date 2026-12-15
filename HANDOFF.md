# FinanceOS — handoff

Where the project stands, for whoever (human or Claude session) picks it up next.
Last updated: 15 December 2026.

## Start here

1. Read [`CLAUDE.md`](CLAUDE.md) — the non-negotiable accounting rules (no LLM math or posting,
   balanced entries, integer paise, every figure traceable). They are enforced by tests.
2. Read [`README.md`](README.md) for setup, roles and architecture, then
   [`docs/managed-service-report.md`](docs/managed-service-report.md) for the latest feature work.
3. Run the app and the checks:
   ```bash
   npm install
   npm run dev      # http://localhost:3000 — pick a demo persona on the sign-in page
   npm run check    # typecheck + lint + 124 tests; must pass before finishing any change
   ```

## What is built

- **Core product:** double-entry accounting, document upload with extraction and human approval,
  invoices, bank import and reconciliation, reports with drill-down to records, grounded assistant,
  compliance tracker, CA portal.
- **Managed finance service:** FinanceOS staff (admin / operator), client engagements with an
  11-item onboarding checklist, requests and messages, a 12-step monthly close with period lock,
  versioned tax rules that need professional approval, a deterministic advance-tax engine,
  CA reviews, role-specific dashboards, Tally / Zoho Books **file-import validation only**
  (no live integration).
- **Demo:** four personas (owner, operator, CA reviewer, admin) on fictional companies
  ("Acme Commerce Pvt. Ltd.", "Bluewave Foods LLP (Demo — fictional)").

Docs: [`docs/accounting-principles.md`](docs/accounting-principles.md),
[`docs/qa-report.md`](docs/qa-report.md), [`docs/managed-service-plan.md`](docs/managed-service-plan.md),
[`docs/ux-direction.md`](docs/ux-direction.md), screenshots in [`docs/screenshots`](docs/screenshots).

## Two modes

| Mode | When | Data |
|---|---|---|
| Local | `NEXT_PUBLIC_SUPABASE_URL` not set | JSON file in `.data/`. Fine on a laptop; **on Vercel it is per-instance and temporary**, which logs users out between pages. |
| Supabase | Supabase URL + keys set | Postgres with Row Level Security; the real deployment mode. |

## Deployment status

- **Code:** GitHub `raghuramsakamuri-rgb/Fianceos`, branch `main`. Pushes to `main` auto-deploy.
- **Hosting:** Vercel project `fianceos` under the `raghuramsakamuri-rgb` Vercel account.
- **Database:** Supabase connected to the Vercel project via the Vercel integration.

### Setup status (15 December 2026)

Done:

1. **Tables created.** Migrations `0001` → `0007` have been run in the Supabase SQL Editor
   (project `ooknmojvspzqzrzredxx`): 37 tables, all with RLS, 44 triggers, private `documents` bucket.
   `0006` grants table privileges to `authenticated` and `service_role`; newer Supabase projects
   no longer do this by default, and without it every query failed with "permission denied".
   `0007` backfills `public.users` for accounts created before the migrations (the admin's
   own login was one; its dashboard failed on a foreign key until then).
2. **Supabase Auth URLs:** Site URL = `https://fianceos.vercel.app`; `https://fianceos.vercel.app/**`
   added to Redirect URLs (alongside the integration's `fianceos-*-raghuramsakamuri-rgb` entries).
3. **Vercel env vars (Production):** Supabase keys (from the integration), `NEXT_PUBLIC_APP_URL`,
   `MAX_UPLOAD_MB=4`, `PLATFORM_ADMIN_EMAILS`, `DEMO_USER_EMAIL` (a `+demo` alias, deliberately
   not the admin's own address: anyone who clicks the demo button is signed in as that user),
   `DEMO_USER_PASSWORD` (secret). `OPENAI_API_KEY` is not set, so AI runs rule-based.
4. **Live test:** all four demo personas sign in and every page in their menus loads; reports
   balance; posting an entry works.

Still to do:

- Sign up a real account on the live site (needs a real inbox for the confirmation email).
- Preview deployments have no env vars, so they run in Local mode.

## Known limitations (do not paper over)

- Shipped tax rules are **drafts**; a qualified CA must verify each rate and date and approve it
  in the app before any client sees an estimate. Until then the app shows "Professional review required".
- No tax filing, tax payment or government-portal submission — by design for the first release.
- Tally / Zoho Books: file import and validation only; nothing is posted automatically.
- Plan fees are not configured, so there is no billing.
- Partner CA firms are marked directly in the database (`ca_firms.is_partner`).

## For a new Claude session

Suggested first message:

> Read HANDOFF.md, CLAUDE.md and docs/managed-service-report.md. The site is on Vercel with
> Supabase connected; help me finish the "Still to do" steps and test the live site.

A full transcript of the original build conversation was exported separately (not in the repo).
