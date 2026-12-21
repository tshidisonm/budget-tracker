# Spec: Google Sign-In + app PIN + Google Drive JSON storage

> Status: Approved on 2026-12-19 · Amended 2026-12-19 (approved): permanent
> category IDs and deletion records, so deletes and renames sync correctly
> (see "Merge rules").

## Summary
Require Google sign-in plus an app PIN every time the Budget Ledger app is
opened, and store the budget data in the user's own Google Drive as a JSON
document (replacing today's optional CSV backup). Local SQLite stays the
working store while signed in, and is wiped on sign-out once Drive has a
confirmed copy.

## Current state (for context)
- Data lives in SQLite (sql.js) in the browser, saved to IndexedDB; works offline.
- Tables: `months` (`year_month`, `income`, `updated`) and `categories`
  (`month_id`, `name`, `planned`, `actual`, `sort_order`, `updated`).
- Optional Drive backup ([drive.js](../drive.js)): Google Identity Services
  (GIS) OAuth token flow, `drive.file` scope, user-pasted OAuth Client ID,
  mirrors a `budget_backup.csv` file and merges the remote CSV on sync
  (newest `updated` wins).
- Manual CSV export and import buttons.
- No login: anyone who opens the app sees the budget.

## Problem
The app is used on a device that other people can pick up. Today anyone who
opens the app sees the full budget — there is no access control at all.

## Goals
- Only the owner — someone who completes Google sign-in **and** knows the app
  PIN — can view or edit the budget.
- Both checks happen on every launch, so an unattended device doesn't expose data.
- Budget data lives in the owner's Google Drive as a JSON document, and is
  removed from the device on sign-out.

## Non-goals
- Encrypting local data while signed in.
- Any offline access to budget data.
- Sharing one budget between several Google accounts, or several budgets per account.
- Sign-in providers other than Google.
- Deleting or cleaning up the legacy `budget_backup.csv` in Drive.
- Any server or backend; the app stays fully static on GitHub Pages.

## Key decisions
- **Local SQLite (sql.js) in IndexedDB stays the working store** while signed in;
  all reads and writes go to it first.
- **Drive holds the persistent copy** as `budget_data.json`.
- **Sign-in (Google + PIN) is required on every launch.**
- **Offline = locked.** Without a connection, the budget can't be viewed or
  edited. This is a **deliberate exception** to AGENTS.md's "offline-capable"
  rule: the app shell still loads offline via the service worker, and data is
  still persisted locally, but it is hidden until an online sign-in.

## User-facing behavior

### Screens
1. **Offline screen** — "You're offline. Connect to the internet to sign in."
   Shown at launch with no connection, and whenever the connection drops.
2. **Sign-in screen** — "Sign in with Google" button. Always opens Google's
   account chooser (never signs in silently).
3. **Set PIN screen** — first sign-in for an account with no PIN in Drive:
   enter a 6-digit PIN twice.
4. **Enter PIN screen** — every other sign-in. Has a **Forgot PIN** link.
   While a reset is pending, it also shows "PIN reset requested — you can set a
   new PIN after <date and time>."
5. **Keep or discard screen** — only when the device has budget data from
   before this update (see Migration).
6. **Budget screen** — the existing app, plus: the signed-in email, a
   **Sign out** button, a **Change PIN** option, and a backup status line.
   The CSV export/import buttons and the Client ID field are gone.

### Launch flow
1. Offline → Offline screen. Stop.
2. Sign-in screen → Google account chooser.
3. Look up the account's `budget_pin.json` in Drive → Set PIN or Enter PIN.
4. Resolve local data:
   - None → load from `budget_data.json` (or seed a fresh month if none exists).
   - Owned by this account → use it, and upload it in case the last change
     didn't reach Drive.
   - Owned by a different account → wipe it without showing it, then load from Drive.
   - No owner (pre-update data) → Keep or discard screen.
5. Budget screen.

### While signed in
- **Backup after every change:** each change is saved locally, then uploaded
  to Drive shortly after (debounced, like today's auto-backup). Before each
  upload the app downloads the current Drive JSON and merges it with local data
  (see "Merge rules"), so two devices on the same account don't overwrite each
  other's newer changes.

### Merge rules
- **Months** are matched by `yearMonth`; the side with the newer `updated` wins
  for `income`. (Months can't be deleted in the app.)
- **Categories** are matched by a **permanent ID (`uid`)**, not by name. A `uid`
  is a random UUID (`crypto.randomUUID()`) assigned when the category is
  created and never changed, including on rename.
- For a category on both sides, the side with the newer `updated` wins for the
  **whole row**: name, planned, actual, sort order and deleted state. Renaming
  just updates `name` and `updated`, so it syncs like any other edit.
- **Deleting a category keeps a deletion record**: the row stays with
  `deleted: true` and a new `updated`, and is hidden in the app. The deletion
  then wins over older edits, and the category doesn't come back from Drive.
  An edit made on another device *after* the deletion (newer `updated`) brings
  it back — newest change wins, consistently.
- A category that exists on only one side is added to the other (including
  deletion records).
- Deletion records are kept indefinitely (they are small); cleaning them up is
  out of scope.
- Two devices that each add a category with the same name in the same month
  get two categories (different `uid`s). Accepted; the user can delete one.
- The backup status line shows "Backed up", "Backing up…", or "Backup failed — retrying".

### Sign-out
- **Manual:** the Sign out button.
- **Automatic:** after **15 minutes with no taps, typing or scrolling**. The app
  stores a last-activity time and checks it on a timer and whenever the app
  becomes visible or focused again (mobile browsers pause timers in the background).
- Both run the same steps: upload the latest data → confirm the upload
  succeeded → wipe the local database (IndexedDB and in memory) → Sign-in screen.
- If the upload can't complete, the data is **not wiped** (see Edge cases).
- Closing the tab or app does not sign out or wipe; leftover data is handled at
  the next launch (step 4 above).

## App PIN
Why: if the device's browser is already signed in to Google, Google sign-in is a
single click on the account chooser. The PIN is the part only the owner knows.
- **6 digits.** Set on the account's first sign-in (entered twice).
- **Stored as a salted hash in Drive**, in an app-created file `budget_pin.json`
  (PBKDF2-SHA-256 via Web Crypto, random 16-byte salt, ≥ 210,000 iterations).
  The PIN itself is never stored or sent anywhere. The same PIN works on every device.
- **Wrong PIN:** after 5 wrong attempts, the app returns to the Sign-in screen
  and blocks PIN entry on that device for 5 minutes. No data is wiped, so a
  stranger can't destroy unsynced changes by guessing.
- **Change PIN** (while signed in): current PIN, then new PIN twice.
- **Forgotten PIN — in-app reset with a 12-hour wait:**
  1. On the Enter PIN screen, the user taps **Forgot PIN**.
  2. The app asks for Google sign-in again (account chooser). It must be the
     same account; a different account is refused.
  3. The app records a reset request in `budget_pin.json` in Drive
     (`resetRequestedAt`), so it applies on every device and can't be cleared
     by wiping the device. The budget stays locked.
  4. For **12 hours**, sign-in shows the Enter PIN screen with the pending-reset
     notice. Tapping Forgot PIN again does not restart the timer.
  5. **If the correct PIN is entered during the wait**, the reset is cancelled
     (`resetRequestedAt` removed) and the app shows a warning: "Someone requested
     a PIN reset for this account at <time>. It has been cancelled."
  6. **After 12 hours**, the next sign-in skips Enter PIN and shows the Set PIN
     screen; once a new PIN is set, the request is cleared. Budget data is kept.
- Deleting `budget_pin.json` from drive.google.com also resets the PIN (the app
  can't prevent this — it's the user's Drive); see Known limits.

## Migration: existing data on first sign-in
Applies when the device has local data with **no owner tag** (created before this update).
- After Google sign-in and PIN, before showing anything, the app asks:
  **"Budget data found on this device. Keep it for <email>, or discard it?"**
- **Before the prompt**, the app upgrades the pre-update local database: each
  existing category gets a new `uid`, and deletion records are supported from
  then on. (Data is not shown until Keep is chosen.)
- **Keep:** the data is tagged with this account. Then:
  - If the account already has `budget_data.json`, the two are merged using the
    merge rules — with one migration-only step first: a local category whose
    `uid` isn't in Drive, but whose month and name match a Drive category,
    **takes that Drive category's `uid`**, so the same category from before the
    update isn't duplicated.
  - Else, if a legacy `budget_backup.csv` exists in the account's Drive, it is
    merged in: CSV rows have no `uid`, so they are matched by month and name;
    unmatched CSV rows become new categories with new `uid`s.
  - The result is uploaded as `budget_data.json`. The legacy CSV is left untouched.
- **Discard:** a second confirmation ("This permanently deletes the budget data
  on this device"), then the data is wiped and the account's data is loaded from Drive.

## Configuration & security
- The Google OAuth **Client ID is in a committed config file** (`config.js`).
  The Client ID is public by design; committing it to a public repo is fine.
- **No client secret is used or committed.** GIS's browser token flow needs none.
- **Authorized JavaScript origins** in Google Cloud Console are locked to the
  GitHub Pages origin (`https://<user>.github.io`) plus `http://localhost:8080`.
- Drive scope stays **`drive.file`**: the app only sees files it created.
- The account's identity (stable id + email) comes from the Drive `about`
  endpoint (`fields=user`), which `drive.file` allows, so no extra scope is needed.
- The OAuth consent screen may stay in **Testing** mode with a test-user list,
  to limit who can sign in.
- README setup steps are rewritten to match (Client ID in `config.js`, origins,
  PIN reset).

## Known limits (accepted)
- **While signed in, local data is unencrypted** in IndexedDB.
- **Leftover data between sessions:** if the app is closed without signing out,
  or sign-out can't back up, data stays on the device (unencrypted, hidden by the
  app) until the next sign-in. Someone using browser developer tools could read it.
- **The PIN only protects the app.** Someone with the device's one-click Google
  session could still open drive.google.com and download `budget_data.json`, or
  delete `budget_pin.json` to reset the PIN without the 12-hour wait. On a
  shared device, sign out of Google in that browser, or use a private window or
  separate browser profile.
- **The 12-hour wait only delays a determined person.** Someone who keeps the
  device and the Google session for 12 hours, without the owner entering the PIN
  in that time, can set a new PIN.
- **The wrong-PIN counter lives on the device**, so clearing site data resets it.
- **The PIN hash in Drive could be brute-forced offline** by someone who can
  already read the user's Drive — who could read the budget file anyway.

## Edge cases & error states
- **Connection lost while signed in:** the app **locks immediately** — data
  hidden, Offline screen shown. Unsynced changes stay on the device, owned by
  this account, and are uploaded after the next sign-in. When the connection
  returns, the full sign-in (Google + PIN) is required.
- **Sign-out (manual or timeout) while offline or while Drive is failing:**
  local data is **not wiped**; the app locks and shows "Couldn't back up — your
  data is kept on this device until you next sign in."
- **Google access token expires** (about an hour): the app tries a silent token
  refresh. If that fails, it locks (data hidden, no wipe) and requires the full
  sign-in. Same account resumes; a different account follows the
  different-account rule.
- **Drive upload fails while online:** retry with backoff; status shows
  "Backup failed — retrying". Data stays local.
- **Drive JSON unreadable** (corrupt, or a newer `schemaVersion` than the app
  understands): the app does **not** overwrite it, shows an error, and keeps the
  data locked.
- **`budget_data.json` deleted from Drive:** recreated from local data on the next upload.
- **App access revoked in the Google account:** treated as a failed sign-in.
- **Sign-in popup blocked or cancelled:** stay on the Sign-in screen with a
  message and a "Try again" button.
- **New account with no Drive data and no local data:** start with the current
  month seeded with the default categories, as today.

## Data model

### `budget_data.json` (Drive, app-created, `drive.file` scope)
```json
{
  "schemaVersion": 1,
  "exportedAt": 1766140800000,
  "months": [
    {
      "yearMonth": "2026-12",
      "income": 20000,
      "updated": 1766140800000,
      "categories": [
        { "uid": "3f2b9c1e-8a4d-4f6b-9e2a-1c7d5b0a9e44",
          "name": "Rent", "planned": 7000, "actual": 7000,
          "sortOrder": 0, "updated": 1766140800000 },
        { "uid": "a91d0e57-2c3b-4b8e-b1f0-6e4d2a8c7f10",
          "name": "Gym", "planned": 0, "actual": 0,
          "sortOrder": 1, "updated": 1766141000000, "deleted": true }
      ]
    }
  ]
}
```
- Mirrors the SQLite tables; local autoincrement ids are not stored. Months are
  keyed by `yearMonth`; categories by their permanent `uid` (see "Merge rules").
- `deleted` is present (and `true`) only on deletion records.
- `schemaVersion` lets future changes migrate the format.
- Since 2026-12-21 the app writes `schemaVersion: 2`, which adds `debts` and a
  category `debtUid` (see `specs/debts.md`). Version 1 files are still read.
- Version 3 adds `groups` and the category fields `groupUid`, `paid` and
  `actualBeforePaid` (see `specs/budget-screen-refactor.md`). Versions 1 and 2
  are still read.
- Version 4 adds each month's `notes`, the group comments (see
  `specs/group-comments.md`). Versions 1–3 are still read.

### SQLite changes
- `categories` gains `uid TEXT` (unique, required) and `deleted INTEGER NOT NULL
  DEFAULT 0`. Existing rows get a `uid` during the upgrade.
- Deleting a category sets `deleted = 1` and `updated = now` instead of removing
  the row. Every query that lists or totals categories excludes deleted rows.

### `budget_pin.json` (Drive, app-created)
```json
{ "schemaVersion": 1, "algo": "PBKDF2-SHA-256", "iterations": 210000,
  "salt": "<base64>", "hash": "<base64>",
  "resetRequestedAt": 1766140800000 }
```
- `resetRequestedAt` is present only while a Forgot PIN reset is pending.

### Device-local state (localStorage / IndexedDB)
- Owner tag for the local database: Google account id + email.
- Last-activity timestamp.
- Wrong-PIN attempt count and lockout-until timestamp.
- Drive file ids for `budget_data.json` and `budget_pin.json`.

## Acceptance criteria
Each of these should be checkable by hand in the browser (the project has no test suite).

**Access**
1. Given no connection, when the app is launched, then the Offline screen is shown and no budget data is visible.
2. Given a connection, when the app is launched, then the Sign-in screen is shown and no budget data is visible.
3. Given the browser is already signed in to Google, when the user taps "Sign in with Google", then Google's account chooser is shown (no silent sign-in).
4. Given an account with no `budget_pin.json`, when Google sign-in succeeds, then the Set PIN screen is shown, and after a matching 6-digit PIN is entered twice, `budget_pin.json` exists in Drive and contains no plain PIN.
5. Given an account with a PIN, when the correct PIN is entered, then the Budget screen is shown.
6. Given an account with a PIN, when a wrong PIN is entered 5 times, then the app returns to the Sign-in screen and PIN entry is refused for 5 minutes, and no data is deleted.
7. Given `budget_pin.json` has been deleted from Drive, when the user signs in, then the Set PIN screen is shown and the budget data is unchanged.
8. Given the Enter PIN screen, when the user taps Forgot PIN and completes Google sign-in with the same account, then `budget_pin.json` gets a `resetRequestedAt` time, the budget stays locked, and the pending-reset notice is shown.
9. Given a pending reset less than 12 hours old, when the user signs in, then the Enter PIN screen is shown (not Set PIN), and tapping Forgot PIN again does not change `resetRequestedAt`.
10. Given a pending reset, when the correct PIN is entered, then the reset is cancelled (`resetRequestedAt` removed) and the "Someone requested a PIN reset" warning is shown.
11. Given a pending reset at least 12 hours old, when the user signs in, then the Set PIN screen is shown, and after a new PIN is set the budget data is unchanged and the request is cleared.
12. Given a pending reset started on one device, when the user signs in on another device, then the same pending-reset rules apply there.

**Backup and sign-out**
13. Given a signed-in user, when they change an income or category value, then within a few seconds `budget_data.json` in Drive contains the change.
14. Given a signed-in user online, when they tap Sign out, then Drive is updated, the local IndexedDB budget data is deleted, and the Sign-in screen is shown.
15. Given a signed-in user, when 15 minutes pass with no interaction (including while the app is in the background), then the same sign-out steps run as in 14.
16. Given a signed-in user offline, when they tap Sign out, then local data is kept, the data is hidden, and the "Couldn't back up" message is shown.
17. Given a signed-in user, when the connection drops, then the Offline screen is shown immediately and the data is hidden.
18. Given a change made just before the connection dropped, when the same account signs in again online, then the change reaches Drive.

**Accounts and devices**
19. Given local data owned by account A, when account B signs in, then B never sees A's data, A's local data is wiped, and B's data loads from B's Drive.
20. Given the same account on two devices, when each changes a different category, then after both upload, Drive contains both changes.
21. Given a new account with no Drive data, when it signs in, then the current month is shown with the default categories.

**Migration**
22. Given pre-update local data with no owner, when an account signs in, then the Keep or discard screen is shown before any data.
23. Given that screen, when the user chooses Keep, then the data (merged with any `budget_data.json` or legacy `budget_backup.csv`) is shown and uploaded as `budget_data.json`, and `budget_backup.csv` is unchanged.
24. Given that screen, when the user chooses Discard and confirms, then the local data is wiped and the account's Drive data is loaded.

**Removed features and config**
25. The Budget screen has no CSV export button, CSV import button, or Client ID field.
26. The repo contains the Client ID in `config.js` and no client secret.
27. Given a `budget_data.json` with a higher `schemaVersion` than the app supports, when the user signs in, then an error is shown, the data stays locked, and the Drive file is not modified.

**Permanent IDs and deletions** *(added by amendment)*
28. Given the same account on two devices, when device 1 deletes a category and both devices then back up, then the category is gone on both devices and stays gone after further changes and sign-ins, and `budget_data.json` holds it with `deleted: true`.
29. Given the same account on two devices, when device 1 renames a category and both devices then back up, then both devices show only the new name (no duplicate under the old name), and its `uid` is unchanged.
30. Given a category deleted on device 1, when device 2 later edits the same category (newer change), then after both back up the category is back, with device 2's values, on both devices.
31. Given pre-update data on a device and a `budget_data.json` in Drive containing the same months and category names, when the user chooses Keep, then no category is duplicated.
32. Given a category created in the app, when its `budget_data.json` entry is inspected, then it has a `uid`, and deleted categories never appear in the ledger or in the totals.

## Open questions
- None blocking. Implementation will confirm that GIS's token client can always
  show the account chooser (`prompt: 'select_account'`) and silently refresh a
  token mid-session without showing UI.
