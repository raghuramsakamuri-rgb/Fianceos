# FinanceOS — rules for anyone (human or AI) changing this code

@AGENTS.md

## Non-negotiable accounting rule

Never use an LLM to calculate financial statements or post accounting entries. Use deterministic accounting logic. Every journal entry must balance, and every financial number must be traceable to its underlying records.

In practice:

- LLMs may only **read** printed document values, **choose an account code**, or **word** an answer from tool output. They never produce amounts, totals, percentages or postings.
- Only `createJournalEntry()` / `postEntry()` in `src/lib/services/accounting.ts` may set an entry to `posted`. Do not write `status: "posted"` anywhere else.
- Never import `src/lib/agents/openai.ts` (directly or indirectly) from the engine, posting rules, reports, dashboard, reconciliation, invoices, bank or drill-down modules.
- Money is computed in integer paise (`src/lib/money.ts`), never in floats.
- Any new figure shown in the UI must link to its records (use `/accounting?tab=lines&…` via `src/lib/accounting/drilldown.ts`, or a ledger/entry link).
- Posted entries are immutable: correct them with reversal or reclassification entries.

These are enforced by `tests/determinism.test.ts` and `tests/integration.test.ts`. Run `npm run check` before finishing any change. Details: `docs/accounting-principles.md`.
