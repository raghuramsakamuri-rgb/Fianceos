# Accounting principles (non-negotiable)

> Never use an LLM to calculate financial statements or post accounting entries. Use deterministic accounting logic. Every journal entry must balance, and every financial number must be traceable to its underlying records.

## 1. LLMs never calculate or post

| Where an LLM is used | What it may do | What it may never do |
|---|---|---|
| Document Agent (`agents/document-agent.ts`) | **Read** values printed on a document | Compute any value. Total GST is recomputed deterministically by `deriveTaxTotal()` from the tax heads that were read, and a printed total that disagrees is flagged. |
| Accounting Agent (`agents/accounting-agent.ts`) | **Choose one account code** from the business's own chart (rules come first; the LLM is the last fallback, with confidence capped) | Choose amounts, sides or tax splits. Those come from `accounting/posting-rules.ts`. |
| Finance Analyst (`agents/analyst-agent.ts`) | **Choose tools** and **word** the answer | Produce a number. `answerIsGrounded()` rejects any answer containing a number (amount, %, count, lakh/crore conversion) that is not in the deterministic tool output, and the verified deterministic answer is shown instead. |

Everything that produces a financial figure is plain TypeScript with no LLM reachable: the engine, posting rules, reports, dashboard, reconciliation, invoices, payments and the drill-down. `tests/determinism.test.ts` walks the import graph of each of these modules and fails if any chain reaches the OpenAI client.

## 2. Every journal entry balances

Posting is checked at three independent layers:

1. **Service:** `createJournalEntry()` and `postEntry()` (`services/accounting.ts`) are the only code paths that set `status = 'posted'`, and both run `validateEntryLines()`: at least two lines, one side per line, non-negative, at most two decimals, accounts of this business, and debits equal to credits in integer paise. A test fails if any other file writes `status: "posted"`.
2. **Data layer, Supabase:** the trigger `enforce_journal_posting` refuses to post an entry that has fewer than two lines or whose debits don't equal credits, or when the user lacks approve rights. Posted entries and their lines are immutable (`protect_posted_entries`, `protect_posted_lines`), and composite foreign keys stop a line pointing at another tenant's account.
3. **Data layer, local mode:** `LocalStore.guardLedger()` enforces the same invariants as the triggers.

Corrections are never edits: a posted entry is reversed, or reclassified with a new balanced entry, so the original stays in the audit trail.

## 3. Every number is traceable

Every aggregate figure links to the records whose total it is. The Transactions view (`accounting/drilldown.ts`, `/accounting?tab=lines`) lists the exact posted lines and shows a total equal to the figure clicked.

| Figure | Drills down to |
|---|---|
| Dashboard cash balance | Every cash and bank line up to today |
| Expense categories (dashboard, expense report) | Lines in that category for the period |
| P&L account lines, total revenue | That account's or type's lines for the period |
| Balance sheet and trial balance lines | Account ledger; its closing balance equals the figure |
| Cash flow lines | The per-entry cash allocations (`cashFlowContributions()`) that sum to the line |
| Expense by vendor, revenue by customer | Lines tagged to that party (or untagged) |
| AR/AP and aging rows | The invoice's journal entry → source document |
| Journal entry | Its lines, linked invoice or payment, matched bank line, source document and audit trail |
| Assistant answers | Calculation steps and references to the entries or invoices used |

`tests/integration.test.ts` proves on the seeded company that every P&L, cash flow, expense, revenue and balance sheet figure equals the sum of its drill-down.
