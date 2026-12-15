# FinanceOS — UX direction

The product should feel like a calm, precise finance tool (Mercury, Ramp, Stripe), not an admin template. Every screen answers three questions in this order:

1. **Where do I stand?** One or two numbers, stated plainly.
2. **What needs me?** Pending work, with a single clear action each.
3. **What's the detail?** Tables and charts for people who want to dig in.

## Users and their jobs

| User | Opens FinanceOS to… | Primary screen |
|---|---|---|
| Business owner | check cash, see what's unpaid, clear approvals | Dashboard → action items |
| Accountant / CA | work through review queues across clients | CA portal → review queue → document review |
| Reviewer | approve or reject AI-prepared entries | Pending approvals |

## Core workflows (each must have a visible "next step")

1. **First run:** onboarding → dashboard shows a setup checklist (upload a document, import a bank statement, invite the CA, set up compliance deadlines). It disappears once everything is done.
2. **Document review:** upload → review (preview beside the fields) → approve → **next document in queue**, automatically, until the queue is empty.
3. **Month-end close:** import statement → run matching → confirm → resolve the remainder → books agree with the bank (the difference reaches ₹0).
4. **Approvals:** every pending item is reachable in one click from the dashboard's action centre.

## Visual system

- **Type scale (Inter):** page title 22/28 semibold, section title 14 semibold, body 13–14, meta 12, table header 11 uppercase with +0.04em tracking. Use tabular figures for every number.
- **Money:** headline figures show rupees in full weight and paise de-emphasised (`₹4,95,000` + muted `.00`). Tables show full precision, right-aligned, in tabular figures. Negatives go in parentheses in statements.
- **Spacing:** an 8-pt rhythm. 24 px between page sections, 16 px panel padding, 12 px between related controls.
- **Colour:** navy for structure and primary actions, blue (#2563EB) for interactive and selected states, and status colours only for state (paid, overdue, matched). Charts use the validated pair blue #2563EB / orange #D9762B; single-series charts use blue only.
- **Tables:** quiet uppercase headers on a tinted band, 44 px rows, a hover tint, numeric columns right-aligned, the primary column in navy medium weight, and secondary metadata on a second muted line instead of extra columns.
- **Charts:** thin marks, recessive grid, no dual axes, a tooltip on hover, a table view toggle, and no animation (numbers shouldn't wobble).

## Navigation

Grouped sidebar: **Overview** (Dashboard, Assistant) · **Bookkeeping** (Documents, Accounting, Reconciliation) · **Insights & compliance** (Reports, Compliance) · **Workspace** (CA portal, Settings). Badges show only actionable counts.

The period control is a segmented control (This month · Last month · 3 months · This FY · Custom), because it's the most-used filter and shouldn't hide in a dropdown.
