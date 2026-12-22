# Spec: Budget screen refactor — phone-first list, Paid, groups, copy last month

> Status: Approved on 2026-12-21

## Summary
Rework the Budget view for phones. Items become simple rows (name, amount, a
round **Paid** check) grouped under headings the user creates. Tapping the check
marks an item paid for the month, which greys it out and records its Actual.
Tapping the row opens an edit sheet. A new month copies the previous month
instead of starting from the built-in defaults.

## Problem
- The table of editable number boxes is hard to read and use on a phone. Amounts
  aren't formatted, long names get cut off, and the always-visible ✕ is easy to
  tap by mistake, with no undo.
- There's no quick way to tick off what has been paid this month.
- Items can't be grouped (bills, car, savings…), so a long list is hard to scan.
- A new month starts with the 7 built-in default categories instead of the
  user's own items, so every month has to be rebuilt by hand.
- With no income entered, Remaining shows a large negative number in red, which
  looks like an error.

## Goals
- A phone-first list that reads well at 360–430 px wide and still works on
  desktop.
- One tap marks an item paid; pressing and holding a paid item un-marks it, after
  a confirmation.
- User-defined groups with headings and subtotals.
- New months copy the previous month.
- Groups and paid state sync across devices like everything else.

## Non-goals
- Drag-and-drop reordering of items or groups.
- Budgeting rules such as Needs/Wants percentages.
- Changes to the Debts tab, sign-in, PIN or backup behavior.
- Undo for deletes. The confirm step in the edit sheet replaces the stray-tap ✕.

## Key decisions
| Decision | Choice |
|---|---|
| Row interaction | Round ✓ button = Paid; tap row = edit sheet; long-press paid row = "Mark as not paid?" |
| Paid amount | Marking paid sets Actual = Planned; un-marking restores the Actual from before |
| Groups | User's own groups, global across months, heading + subtotal |
| New month | Copy the previous month (items, Planned, groups, order, income); Actual 0, nothing paid |

## User-facing behavior

### Month bar
- `‹  December 2026  ›`. The month name is tappable and opens the month list.
  `›` on the latest month creates the next month, so the separate "+ New month"
  button is removed.

### The list
- Items are shown under group headings in group order. Each heading shows the
  group name and the group's subtotal of Planned. Items with no group go under
  **Other**, shown last.
- Each row has:
  - the **name**, wrapping onto two lines if needed rather than being cut off;
  - the **amount**: `R3 000` (Planned). Once something has been paid towards
    an unpaid item (Actual > 0), it shows `R1 200 of R2 000`;
  - a round **✓ button** on the right, with a tap target of at least 44 px;
  - a small **Debt** tag on debt repayment lines, as now.
- All amounts are formatted `R3 000` (en-ZA grouping, no decimals unless needed).
- **+ Add item** at the bottom of the list opens the edit sheet for a new item.
- No ✕ on rows. Delete is in the edit sheet.

### Paid
- **Tap ✓ on an unpaid item:** the item is marked paid, Actual is set to
  Planned, and the row greys out with the ✓ filled. Paid items stay where they
  are in their group.
- **Press and hold a paid row (about 500 ms), or tap its filled ✓:** a dialog
  asks **"Mark Rent as not paid?"** with the explanation "Its Actual amount
  goes back to R0." (the Actual from before it was marked paid). The buttons
  are **Mark as not paid** and **Keep as paid**. Tapping the filled ✓ gives the
  same dialog, so this also works with a mouse.
- Marking a debt repayment line paid reduces the debt's balance like any Actual
  payment, and un-marking restores it.
- Editing Actual by hand in the edit sheet leaves the paid state as it is.

### Edit sheet (tap a row)
- Fields: **Name**, **Planned**, **Actual**, **Group** (a picker with the
  user's groups, **Other**, and **+ New group…**).
- Buttons: **Save**, **Cancel**, and **Delete item**, which asks to confirm:
  "Delete Rent from December 2026?"
- On a debt repayment line, Name is read-only with the note "Rename it on the
  Debts tab".

### Groups
- **Create** a group from the edit sheet's **+ New group…**, which asks for a
  name. New groups go last.
- **Rename or delete** a group with the **✎** button on its heading, which opens a small
  sheet with the name, **Save**, **Delete group** and **Cancel**. Deleting a
  group moves its items to Other and asks to confirm first.
- **Reorder** groups with **Move up** and **Move down** in the same sheet.
- Groups apply to every month. An item's group belongs to that item in that
  month, and new months copy it.

### Collapsing groups (added 2026-12-21)
- Tapping a group heading (Other too) collapses or expands it; a chevron
  shows which. The **✎** button on the heading opens the group sheet.
- A collapsed group shows only its heading: the name, "2 of 3 paid" (when it
  has items) and its subtotal. Its comment and items are hidden.
- Collapsed groups are remembered on this device, across months and restarts,
  in `localStorage`. They are not synced or backed up, so the Drive format is
  unchanged. Signing out forgets them along with the rest of the local data.
- A budget with no groups has no headings, so nothing can be collapsed.

### New months
- Creating a month copies the **latest earlier month that exists**: every live
  item with its name, Planned, group and order, plus the income. Actual starts
  at 0 and nothing is marked paid.
- Debt repayment lines are copied only for active debts, with Planned set to
  the debt's current monthly payment. An active debt with no line in the
  copied month gets one, in group Other or the group of its most recent line.
  Paid-off and deleted debts get no line.
- If no earlier month exists, the month starts with the built-in defaults, as
  today.

### Summary (side panel on desktop, below the list on phones)
- Income and Remaining stay hidden behind **Show**, as now.
- With income R0, Remaining shows **"Add your income"** instead of a negative
  figure, with no red.
- Total planned, Total actual and Savings rate are unchanged.

## Edge cases
- Tapping ✓ on an item whose Planned is R0 marks it paid with Actual R0.
- A paid item whose Planned is then edited keeps Actual as it is. It doesn't
  follow the new Planned.
- A group deleted on one device while another device moves an item into it: the
  item shows under Other. A group that is unknown or deleted counts as Other.
- Long-press must not also start a text selection or open the edit sheet.
- A month created on two devices at once can copy different items. Accepted,
  the same as duplicate categories today.

## Data model

### `budget_data.json` → `schemaVersion: 3`
```json
{
  "schemaVersion": 3,
  "groups": [
    { "uid": "g-…", "name": "Fixed bills", "sortOrder": 0, "updated": 1766300000000 }
  ],
  "debts": [ … ],
  "months": [
    { "yearMonth": "2026-12", "income": 20000, "updated": …,
      "categories": [
        { "uid": "…", "name": "Rent", "planned": 3000, "actual": 3000,
          "sortOrder": 0, "updated": …, "groupUid": "g-…",
          "paid": true, "actualBeforePaid": 0 }
      ] }
  ]
}
```
- `groups`, `groupUid`, `paid` and `actualBeforePaid` are optional, so version 1
  and 2 files still load. The app always writes version 3, so an older cached
  app refuses the file instead of dropping groups (the same reasoning as the
  move to version 2).
- Groups merge by `uid`, and the newer `updated` wins the whole row, with
  deletion records kept. `groupUid`, `paid` and `actualBeforePaid` are part of
  the category row.

### SQLite
- New table `groups(id, uid UNIQUE, name, sort_order, updated, deleted)`.
- `categories` gains `group_uid TEXT`, `paid INTEGER NOT NULL DEFAULT 0`,
  `actual_before_paid REAL`.

## Acceptance criteria
1. Given a 390 px-wide screen, the Budget view shows no horizontal scrolling; long item names wrap; every amount is formatted like `R3 000`.
2. Given an unpaid item Rent (Planned R3 000, Actual R0), when the user taps its ✓, then the row is greyed with a filled ✓ and Actual is R3 000; Total actual includes it.
3. Given a paid item, when the user presses and holds it, then "Mark Rent as not paid?" appears with **Mark as not paid** and **Keep as paid**; choosing Mark as not paid restores Actual to R0 and un-greys the row; Keep as paid changes nothing.
4. Given a paid item, when the user taps its filled ✓, then the same dialog appears.
5. Given a debt line marked paid, then the debt's balance drops by its Planned; un-marking restores the balance.
6. Given any row, when the user taps it (not the ✓), then the edit sheet opens with Name, Planned, Actual and Group; Save applies changes; Delete item asks to confirm and then removes the row.
7. Given the edit sheet, when the user picks **+ New group…** and enters "Car", then the item appears under a "Car" heading whose subtotal is the sum of Planned in it.
8. Given a group heading, when the user renames, moves or deletes the group, then headings update in every month; on delete its items move to Other.
9. Given December with the user's own items and groups, when January is created, then January has the same items, Planned, groups, order and income, with all Actual R0 and nothing paid.
10. Given an active debt and a paid-off debt, when a new month is created, then it has a line for the active debt with Planned = its current monthly payment and none for the paid-off one.
11. Given no earlier month, when a month is created, then it has the built-in default items.
12. Given income R0, then Remaining reads "Add your income" with no red, once revealed with Show.
13. Given two devices on one account, when device 1 creates a group and marks an item paid, then after both back up, device 2 shows the group and the paid item.
14. Given a version 2 `budget_data.json`, when the user signs in, then it loads (no groups, nothing paid) and the next backup writes version 3 with the data unchanged.
15. Given the month bar, then there's no "+ New month" button, and `›` on the latest month creates the next one.
16. Given a group with 3 items, 1 paid, when the user taps its heading, then its items and comment hide and the heading shows "1 of 3 paid" and the subtotal; tapping again shows them.
17. Given a collapsed group, when the user changes month or reopens the app, then it is still collapsed; after signing out and in again, every group is expanded.
18. Given a group heading, when the user taps its ✎, then the group sheet opens and the group does not collapse.

## Open questions
- None blocking.
