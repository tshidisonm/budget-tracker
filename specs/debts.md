# Spec: Debts with repayments in the monthly budget

> Status: Approved on 2026-12-21

## Summary
Let the user keep a list of debts in the app. Each debt has a monthly repayment
line that appears in the monthly budget like any other category. What the user
records as **Actual** on that line is taken off the debt's balance. Debts live in
a new **Debts** tab, and are backed up to Drive with the rest of the budget.

## Problem
Debt repayments are budgeted today as ordinary categories, but nothing tracks
how much is still owed. The user has to keep balances somewhere else and work
out by hand how each month's payments change them.

## Goals
- Keep a list of debts, each with a name, balance and monthly payment.
- Add each active debt's repayment to the budget automatically each month.
- Bring each debt's balance down by what was actually paid.
- Show the total owed and which debts are paid off.
- Sync debts across devices through `budget_data.json`, with the same
  newest-change-wins rules as categories.

## Non-goals
- Interest: no interest rate, no interest added to balances.
- Payoff planning: no debt-free date, snowball or avalanche order.
- Extra details per debt: no lender, account number or debit date.
- Hiding debt balances. They stay visible; only income and Remaining are hidden
  behind Show.
- Linking more than one line per month to a debt, or linking existing
  categories to a debt.

## Key decisions
| Decision | Choice |
|---|---|
| How debts relate to the budget | Repayments are budget lines linked to a debt |
| Balance | Starting balance minus all Actual payments; no interest; the user can correct it by hand |
| Monthly line | Added automatically to the current month and to every new month while the debt is active |
| Fields | Name, balance, monthly payment only |
| Where | A separate Debts tab (Budget / Debts switch) |
| Privacy | Balances always visible |
| Deleting a debt | Past lines kept as ordinary categories; current and later lines removed only if nothing was paid |

## User-facing behavior

### Budget / Debts switch
- Below the header, a two-way switch: **Budget** | **Debts**. Budget is shown
  after every unlock.
- The month selector belongs to the Budget view only.

### Debts tab
- **Total owed** at the top: the sum of the balances of active debts.
- One row per debt: name, balance, monthly payment. A paid-off debt shows
  **Paid off** instead of a balance and is listed after the active ones.
- **+ Add debt** opens a form: Name (required), Current balance (required, more
  than 0), Monthly payment (required, 0 or more).
- Tapping a debt opens the same form to edit it, plus **Delete debt** (asks to
  confirm).

### Balance
- `balance = openingBalance − (sum of Actual on all of the debt's lines, in every month)`.
  Deleted lines don't count.
- Editing **Current balance** in the form corrects it: the app stores a new
  `openingBalance` so the balance comes out at the number typed, given the
  payments recorded so far.
- Changing an Actual amount in any month, past or present, changes the balance
  straight away.
- A debt is **paid off** when its balance is 0 or less. If a payment takes it
  below 0, it shows "Paid off (overpaid R…)". It becomes active again if its
  balance goes above 0, for example after a payment is corrected.

### Repayment lines in the budget
- **Adding a debt** adds its line to the current calendar month (if that month
  exists yet): name = the debt's name, Planned = the monthly payment, Actual = 0.
- **Creating a month** adds one line for each active (not paid off) debt, with
  Planned = the monthly payment.
  (Since the budget-screen refactor, a new month copies the previous one. Its
  debt lines are copied for active debts only, with the current monthly
  payment as Planned. See `specs/budget-screen-refactor.md`.)
- A repayment line shows a small **Debt** tag. Its Planned and Actual are
  edited like any category. Its name follows the debt and can't be edited on the
  line.
- **Renaming a debt** renames its line in the current month and in later months
  that exist. Past months keep the old name.
- **Changing the monthly payment** affects months created from then on. Lines
  that already exist keep their Planned.
- **Deleting a repayment line** in a month works like deleting any category. The
  line isn't added back to that month, and its Actual stops counting.
- Repayment lines count in Total planned, Total actual and Remaining, like any
  category.

### Deleting a debt
- The debt is removed from the Debts tab (kept as a deletion record).
- In past months, its lines stay as ordinary categories: no Debt tag, and the
  name becomes editable.
- In the current month and later months that exist, its line is deleted if
  its Actual is 0. If something was paid, the line stays as an ordinary
  category.
- New months don't get a line for it.

## Merge rules (additions)
- **Debts** are matched by a permanent `uid` (UUID). On both sides, the newer
  `updated` wins the whole row: name, opening balance, monthly payment and
  deleted state. A debt on only one side is added to the other. Deletion records
  are kept, as for categories.
- A category's `debtUid` is part of the category row and follows the category
  rules.
- The balance is always worked out from the merged data; it is never stored.
- Two devices that each create the same month may both add a line for the same
  debt. That month then has two lines for the debt, both counted. Accepted, the
  same as duplicate categories; the user can delete one.

## Edge cases
- A line whose `debtUid` names an unknown or deleted debt is shown as an
  ordinary category.
- Editing the balance to 0 marks the debt paid off.
- A monthly payment of 0 still adds a line, with Planned 0.
- Moving to a future month with the month selector creates that month, so it
  gets lines for the active debts at that time.
- An older app version that only knows `schemaVersion` 1 must not overwrite
  debts. Bumping `schemaVersion` to 2 makes it refuse the file (existing AC 27)
  instead of dropping the debts.

## Data model

### `budget_data.json` (schemaVersion 2)
```json
{
  "schemaVersion": 2,
  "exportedAt": 1766300000000,
  "debts": [
    { "uid": "c0a8e7d2-5b1f-4e39-9a64-2f7d8b3c1e05",
      "name": "Car loan", "openingBalance": 85000, "monthlyPayment": 3500,
      "updated": 1766300000000 }
  ],
  "months": [
    { "yearMonth": "2026-12", "income": 20000, "updated": 1766140800000,
      "categories": [
        { "uid": "6d1f…", "name": "Car loan", "planned": 3500, "actual": 3500,
          "sortOrder": 7, "updated": 1766300000000,
          "debtUid": "c0a8e7d2-5b1f-4e39-9a64-2f7d8b3c1e05" }
      ] }
  ]
}
```
- `debts` and `debtUid` are optional, so a version 1 file reads as having no
  debts.
- The app reads versions 1 and 2, and always writes version 2.
- `deleted: true` marks debt deletion records, as for categories.

### SQLite changes
- New table `debts(id, uid TEXT UNIQUE NOT NULL, name, opening_balance,
  monthly_payment, updated, deleted INTEGER NOT NULL DEFAULT 0)`.
- `categories` gains `debt_uid TEXT` (null for ordinary categories).
- When a debt is deleted, its past lines have `debt_uid` cleared, with a new
  `updated`.

## Acceptance criteria
1. Given the Budget view, when the user taps **Debts**, then the Debts tab shows Total owed and **+ Add debt**; tapping **Budget** returns to the budget.
2. Given the Debts tab, when the user adds "Car loan", balance R85 000, payment R3 500, then it is listed with balance R85 000, Total owed includes it, and the current month has a "Car loan" line with a Debt tag, Planned R3 500 and Actual R0.
3. Given that line, when the user sets Actual to R3 500, then the Debts tab shows balance R81 500.
4. Given a past month's repayment line, when its Actual is changed, then the debt's balance changes by the difference.
5. Given an active debt, when a new month is created, then it has a line for the debt with Planned = the monthly payment.
6. Given a debt whose balance reaches 0, then it shows **Paid off**, doesn't count in Total owed, and new months don't get a line for it.
7. Given a debt, when the user edits Current balance to R50 000, then the balance shows R50 000, and later payments reduce it from there.
8. Given a debt, when the user renames it, then its lines in the current and later months show the new name, and past months keep the old name.
9. Given a debt, when the user changes its monthly payment, then existing lines keep their Planned, and the next new month uses the new amount.
10. Given a debt with a paid line in a past month and an unpaid line in the current month, when the user deletes the debt and confirms, then the debt is gone from the Debts tab, the current month's line is gone, and the past line stays as an ordinary category with an editable name.
11. Given the same account on two devices, when device 1 adds a debt and both back up, then device 2 shows the debt and the same balance.
12. Given a debt deleted on device 1, when both devices back up, then it stays deleted on both, and `budget_data.json` holds it with `deleted: true`.
13. Given a `budget_data.json` with `schemaVersion` 1, when the user signs in, then the budget loads with no debts, and the next backup writes `schemaVersion` 2 with the months unchanged.
14. Given a repayment line, then its name can't be edited, and its Planned and Actual count in Total planned, Total actual and Remaining.
15. Given the app locks and is unlocked again, then the Budget view is shown.

## Open questions
- None blocking.
