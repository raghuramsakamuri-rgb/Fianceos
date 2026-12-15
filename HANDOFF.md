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

### Still to do (in order)

1. **Create the tables.** In the Supabase dashboard → SQL Editor, run each file in
   [`supabase/migrations`](supabase/migrations) in order: `0001` → `0002` → `0003` → `0004` → `0005`.
   Until this is done, sign-in on the live site fails.
   The migrations and the full demo seed have been run against real Postgres (PGlite) —
   see `tests/postgres-seed.test.ts` — but not yet against the hosted Supabase project.
2. **Supabase → Authentication → URL Configuration:** Site URL = the Vercel address;
   add `https://<site>.vercel.app/**` to Redirect URLs.
3. **Vercel → Settings → Environment Variables**, then **Redeploy**:

   | Variable | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | set by the Supabase integration — confirm they exist |
   | `NEXT_PUBLIC_APP_URL` | the Vercel address |
   | `DEMO_USER_EMAIL` / `DEMO_USER_PASSWORD` | an email you own and a strong password (enables the demo button) |
   | `PLATFORM_ADMIN_EMAILS` | the email that should become the first FinanceOS admin |
   | `MAX_UPLOAD_MB` | `4` (Vercel limits request bodies to 4.5 MB) |
   | `OPENAI_API_KEY` | optional — without it extraction and the assistant run rule-based |

   Full list with comments: [`.env.example`](.env.example). Secrets never go in the repo.
4. **Test on the live site** with each demo persona, then sign up a real account.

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
