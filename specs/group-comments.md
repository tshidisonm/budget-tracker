# Spec: Monthly comments on groups

> Status: Approved on 2026-12-21

## Summary
Any group on the Budget screen, including Other, can have a comment for one
month, such as "Rent went up by R500 this month". The comment shows as a grey
line under the group heading. You add or edit it from the group sheet, which
opens from the heading's ✎ button.

## Problem
There's nowhere to note why a group looks different in a given month, such as a
price increase, a one-off expense or a reminder. Item names aren't a good place
for that, because they are copied into every new month.

## Goals
- One comment per group per month, which shows on the budget screen.
- Other, the heading for ungrouped items, can have a comment too.
- Comments sync across devices and are backed up to Drive like everything else.

## Non-goals
- Comments on single items.
- More than one comment per group per month, or a comment history.
- Copying comments into a new month.
- Comments on the Debts tab.
- Formatting such as bold or links. Comments are plain text.

## Key decisions
| Decision | Choice |
|---|---|
| Scope | Per group, per month |
| Display | Always-visible grey text under the heading |
| Editing | In the group sheet (the heading's ✎ button) |
| Other | Can have a comment, through a sheet that only has the comment field |
| New months | Comments are not copied |

## User-facing behavior
- **Display:**
  - A group with a comment for the month shows it in full under its heading, in
    smaller grey text, above the group's items.
  - Line breaks are kept. A long comment wraps, and nothing scrolls sideways at
    390 px.
  - Groups without a comment look the same as they do today.
- **Your own groups:**
  - The group sheet gains a "Comment for <Month YYYY>" box, a text area above
    the rename field that shows the current comment.
  - Saving the sheet saves the comment as well as the name.
- **Other:**
  - When Other's heading is visible (that is, when you have groups), tapping its ✎
    opens a sheet titled "Other". The sheet has only the comment box, Save and
    Cancel. It has no rename, move or delete.
  - When there are no groups, the list is flat with no Other heading, so there
    is nowhere to show a comment. Any Other comment already saved stays stored
    and reappears once a group exists.
- **Clearing:** emptying the box and saving removes the comment.
- **Length:** at most 500 characters. Spaces at the start and end are trimmed,
  and a comment that is only spaces counts as empty.
- **Months:** the comment belongs to the month being viewed. Switching months
  shows that month's comments. A newly created month starts with no comments.

## Edge cases
- **Deleting a group:** its comments in every month are deleted. They do not
  move to Other.
- **Two devices** editing the same group's comment for the same month: the
  newer edit wins, the same as other fields. A cleared comment is a change too,
  so clearing it on one device clears it on the other.
- **A comment for a group the device doesn't know** (for example, its deletion
  synced first) is kept in the data but not shown.
- **Hidden income:** comments are not hidden with income and Remaining.
- **Signing out** wipes comments along with the rest of the local data, as
  `specs/google-signin-drive-json.md` already requires.

## Data model
- **SQLite:** a new `group_notes` table.
  - Columns: `month_id` (references `months`, ON DELETE CASCADE), `group_uid`
    (the group's uid, or `''` for Other), `text`, `updated`.
  - The primary key is (`month_id`, `group_uid`).
  - Clearing a comment keeps the row with `text = ''`, so the clear syncs.
- **budget_data.json:** `schemaVersion` becomes 4. Each month gains
  `"notes": [{ "group": "<uid>" | null, "text": "...", "updated": 1734567890 }]`,
  where `null` means Other.
  - Version 1–3 files are still read, as having no notes.
  - A file newer than version 4 is refused with the existing "newer version"
    message.
- **Merge:** notes are matched by (month, group). The newer `updated` wins.
- **Validation:**
  - `notes` must be an array if present.
  - `text` must be a string of at most 500 characters.
  - `group` must be a string or null.
- Service worker cache bump.

## Acceptance criteria
1. Given a group, when I tap its heading's ✎, type a comment and save, then the
   comment shows under that heading for this month only.
2. Given a comment on Housing in December, when I switch to January, then
   Housing shows no comment there.
3. Given December has comments, when January is created from it, then January
   has no comments.
4. Given at least one group exists, when I tap the Other heading, then a sheet
   with only a comment box opens, and saving shows the comment under Other.
5. Given a comment, when I empty the box and save, then the comment disappears.
6. Given a comment over 500 characters, when I save, then the sheet shows an
   error and nothing is saved.
7. Given a comment with line breaks, then it shows with those line breaks, and
   at 390 px nothing scrolls sideways.
8. Given a group with comments, when I delete the group, then its comments are
   gone and Other's comment is unchanged.
9. Given device A edits a comment after device B, when both sync, then both
   show A's text. A clear on A also clears it on B.
10. Given a version 3 `budget_data.json`, when it loads, then everything works
    and there are no comments.
11. Given a version 5 file, when it loads, then the "newer version" error shows.

## Open questions
- None.
