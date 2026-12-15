# QA report

**Scope:** the whole application, tested as a business owner, viewer, reviewer, accountant, a second business owner attempting cross-tenant access, and CA firm members with read, review and full access.

**Method:**
- `tests/qa.test.ts` drives the real server actions and API route handlers as real users, with signed session cookies, against the real services and store. Only Next.js request plumbing (cookies, headers, redirect) is simulated.
- A browser pass as a viewer checked that the UI hides what the server refuses.

Run it with `npx vitest run tests/qa.test.ts`; it is also part of `npm run check`.

## Findings and fixes

| # | Area | Finding | Fix |
|---|---|---|---|
| 1 | Missing GST | GST on a bill from a supplier **without a GSTIN** (or bought by a business with no GSTIN) was booked as input tax credit, which can't be claimed | Posting rule `inputTaxCredit: false` puts the tax into the cost, and the review screen warns about it |
| 2 | Ledger integrity | Invoices whose entry was **pending or rejected** appeared in payables/receivables (AP ₹14,290 vs ledger ₹10,750) | Open items include only invoices with a posted entry; credit/debit notes count with their sign, so AR/AP always equal the control accounts |
| 3 | Ledger integrity | Rejecting an entry left its invoice open, and the document couldn't be re-submitted | Rejection cancels the invoice and returns the document to review; the duplicate check (and a new partial unique index) ignores cancelled invoices |
| 4 | Ledger integrity | Reversing a **payment** didn't reopen its invoice | Reversal voids the payment and recomputes the invoice; an invoice can't be reversed while payments exist |
| 5 | Reconciliation | Reversing a reconciled entry left its bank line "matched" | Reversal or rejection un-matches the bank line (audited) |
| 6 | Payments | Payments could be dated before the invoice or in the future | Refused with a clear message (advances go to the party's account) |
| 7 | Tenant isolation | A vendor's default account could be set to **another business's** account | Validated in the service and by a new DB trigger; GSTINs on parties are also validated |
| 8 | Tenant isolation | Compliance tasks could be assigned to users or firms outside the business | Only active members or CA firms with active access (service + DB trigger) |
| 9 | Documents | A PDF uploaded as a "bank statement" was silently treated as an invoice | Marked failed with "upload the CSV/XLSX export" |
| 10 | CA portal | Opening a client without access threw an unhandled error | Returns a clean refusal |
| 11 | UI permissions | Viewers saw "Review N waiting", "Reset demo data" and action CTAs they can't use | Hidden or shown as "View" for view-only roles |

Database changes for Supabase are in `supabase/migrations/0004_qa_fixes.sql`.

## Verified as already correct (no change needed)

- **Rejected uploads:** empty, spoofed, oversized and unsupported files.
- **Duplicates:** byte-identical files are refused; the same invoice in a different file can't be approved twice; overlapping bank statements don't double count; duplicate bank lines are flagged.
- **Unapprovable documents:** inconsistent totals and non-invoice PDFs can be reviewed but never approved. Nothing is invented, and future-dated invoices are flagged.
- **Images without OCR:** require manual entry before approval.
- **Reconciliation guards:** wrong-direction payments, different-amount manual matches, double booking, excluding a matched line, and booking to the bank account itself are all refused.
- **Roles:** viewers can't change anything; reviewers can approve but not create or upload; accountants can't manage the business; nobody can remove the owner or invite a second owner.
- **Cross-tenant:** every action with another business's IDs is refused (files, entries, documents, lines, accounts, bank lines, invoices, vendors, members); the active-business cookie can't be pointed at another tenant; exports contain only your own data.
- **CA access:**
  - No access until the business approves, and a CA can't approve its own request.
  - Access requests reveal nothing about whether a business exists.
  - Read access is view-only; full access allows bookkeeping but not settings or demo reset; revoking access cuts it immediately.
  - A CA can't make document requests or approvals for a business that hasn't granted access, and outsiders can't invite people into a firm.
- **Hostile input:** file names are sanitised and stored under the business prefix; CSV exports neutralise spreadsheet formulas.
