# Google Sign-In + app PIN + Drive JSON storage — Implementation Plan

> Derived from: [google-signin-drive-json.md](google-signin-drive-json.md)
> Spec status: Approved on 2026-12-19 · Amended 2026-12-19 (permanent category IDs and deletion records)

Constraints from [AGENTS.md](../AGENTS.md): vanilla JS, no package manager,
build step or new dependencies; serve with `python3 -m http.server 8080`.
The spec's "offline = locked" rule is a deliberate, approved exception to the
"offline-capable" rule — the app shell must still load offline.

Keep the existing pattern: plain `<script>` files that each expose one
`window.*` object, loaded in order from `index.html`.

## Note: why categories need permanent IDs

The current merge in `mergeRemoteCsv` ([db.js:215](../db.js#L215)) matches
categories by name and adds any remote row missing locally, so with a merge
before every upload, deleted categories would come back and renamed ones would
duplicate. The spec amendment fixes this with a permanent `uid` per category and
deletion records (spec: "Merge rules"). Milestone 2 implements it.

## Milestones

Each milestone should leave the app loadable. Milestones 1–2 don't change
behaviour visible to users; the gate goes live in Milestone 5.

### 1. Config and Drive client
- Add `config.js` exposing `window.BudgetConfig = { googleClientId: '…' }`
  (placeholder value; real ID filled in by the owner). Load it before
  `drive.js`.
- `drive.js`:
  - Read the Client ID from `BudgetConfig`; delete `getClientId`/`setClientId`/
    `isConfigured` and the `budget_drive_client_id` localStorage key.
  - `signIn({ loginHint })` → `requestAccessToken({ prompt: 'select_account', hint })`.
    Never `consent` or `''` at sign-in (spec: account chooser always shown).
  - `refreshSilently()` → `requestAccessToken({ prompt: '' })` for mid-session
    token refresh only; rejects instead of showing UI.
  - `getAccount()` → `GET drive/v3/about?fields=user(permissionId,emailAddress,displayName)`;
    `permissionId` is the stable account id.
  - Generic file helpers by name: `readJsonFile(name)`, `writeJsonFile(name, obj)`
    (multipart upload, `application/json`), `readTextFile(name)` for the legacy
    CSV. Reuse the existing multipart code from `backupCsv`.
  - Cache file ids **per account** (`budget_file_ids:<permissionId>` in
    localStorage) so two accounts on one device never share ids. Drop the id on
    a 404 and search again (spec: deleted file is recreated).
  - Error type that separates "offline/network", "auth expired/revoked" (401/403)
    and "other Drive error", so callers can lock vs retry.
  - Remove `backupCsv`; keep CSV download only via `readTextFile`.
- **Done 2026-12-19.** Differences from the above: `connect`, `trySilentConnect`,
  `disconnect`, `downloadCsv` and `backupCsv` stay as thin temporary wrappers so
  today's optional CSV backup keeps working until Milestones 5–6 remove them.
  The Client ID field was removed from the settings modal now (its backing
  functions are gone), and `config.js` was added to `sw.js` with the cache
  bumped to `budget-ledger-v3` now, so the app shell still loads offline.

### 2. JSON format, permanent IDs and local data control (`db.js`)
- Schema upgrade in `migrateSchema()`: add `categories.uid TEXT` and
  `categories.deleted INTEGER NOT NULL DEFAULT 0`; give every existing row a
  `crypto.randomUUID()`; add a unique index on `uid`. New databases get both
  columns in `CREATE TABLE`.
- Every insert (`seedMonth`, `addCategory`, merges) sets a new `uid`.
- `deleteCategory` → `UPDATE … SET deleted = 1, updated = now` instead of
  `DELETE`. `getMonthData` and any totals filter `deleted = 0`. The `ON DELETE
  CASCADE` path is no longer used for categories.
- `exportJson()` → the spec's `budget_data.json` shape (`schemaVersion: 1`),
  including deletion records with `deleted: true`.
- `mergeJson(doc)` → spec "Merge rules": months by `yearMonth`, categories by
  `uid`, newest `updated` wins for the whole row (name, planned, actual,
  sortOrder, deleted); rows on one side only are added. Returns whether
  anything changed, so the UI can re-render.
- `mergeJson(doc, { adoptByName: true })` → migration-only: before the normal
  merge, a local category whose `uid` isn't in the doc but whose (month, name)
  matches a doc category takes the doc's `uid`.
- `mergeRemoteCsv` (legacy, migration only) → match by (month, name) because
  CSV rows have no `uid`; unmatched rows become new categories with new `uid`s.
- `replaceFromJson(doc)` → rebuild the database from a Drive document.
- `SUPPORTED_SCHEMA = 1`; throw a `SchemaTooNew` error for higher versions
  (spec: never overwrite an unreadable file).
- `hasLocalData()`, `wipeLocal()` → close the sql.js db, `db = null`, delete the
  IndexedDB database (`indexedDB.deleteDatabase('budget-ledger-db')`).
- `initDb({ seedIfEmpty })` → stop auto-seeding on load. Seeding happens only
  when the signed-in account has no Drive data (spec: New account with no Drive data).
- Owner tag: store `{ permissionId, email }` in the same IndexedDB store under
  key `owner`, so `wipeLocal()` removes it along with the data. No owner key
  on an existing database = pre-update data (Migration).
- Remove `importCsv` and `exportAllAsCsv`; keep `mergeRemoteCsv` for the
  one-time legacy merge.
- **Done 2026-12-19.** Differences from the above: `exportAllAsCsv` stays
  (temporary, skips deleted categories) for today's CSV backup until
  Milestone 6. The CSV export/import buttons were removed from `index.html`
  and `app.js` now, since `importCsv` is gone. Also added: merges break
  equal-timestamp ties the same way on every device; `updateCategory` only
  accepts `planned`/`actual`; `initDb({ seedIfEmpty })` defaults to `true` so
  today's boot still seeds; a newer or malformed document is rejected before
  anything local changes. `mergeRemoteCsv` now prefers a live category over a
  deletion record with the same name, and a newer CSV row brings a deleted
  category back.

### 3. Lock screens and markup (`index.html`, `styles.css`)
- Add a `#gate` container with one panel per screen: Offline, Sign in, Set PIN,
  Enter PIN (with Forgot PIN link, pending-reset notice and lockout countdown),
  Keep or discard (plus its second confirmation), Couldn't back up, Error
  (schema too new / unreadable file), and the PIN-reset warning.
- `#app` starts **hidden and empty**. Locking must clear rendered data from the
  DOM (ledger rows, income, summary, month list), not just cover it.
- Budget screen header: signed-in email, **Sign out**, **Change PIN** (modal).
- Remove the Download CSV / Import CSV buttons, the Client ID settings modal,
  and the footer text about data staying on the device.
- Backup status line keeps the existing dot styles: "Backed up",
  "Backing up…", "Backup failed — retrying".
- Match the existing white, minimal styling.
- **Done 2026-12-19.** Differences from the above: screen switching lives in a
  new display-only `gate.js` (`Gate.show(screen, opts)`, `hide()`,
  `clearBudget()`, `setError()`, `setLockout()`, `showResetWarning()`); it holds
  no sign-in logic. `show()` hides `#app` (via `body.locked`) and empties the
  budget from the page. `#app` is **not** hidden at page load yet, so today's
  app keeps working; Milestone 5 makes boot start locked. A "working" spinner
  screen and a Change PIN modal (opened from Settings) were added. The Sign
  out and Change PIN buttons are in the markup but hidden until Milestone 5.
  The CSV buttons and Client ID field were already removed in Milestones 1–2;
  the footer text is updated in Milestone 5, when it stops being true.
  `gate.js` was added to `sw.js`.

### 4. PIN (`pin.js`, new)
- `hashPin(pin, salt?)` → PBKDF2-SHA-256 with Web Crypto, 16-byte random salt,
  210,000 iterations, base64 output. `verifyPin(pin, record)` with a
  constant-time comparison of the derived bytes.
- Read and write `budget_pin.json` through `drive.js`.
- Attempt tracking in localStorage, per account: count, then
  `lockedUntil = now + 5 min` after 5 wrong attempts.
- Forgot PIN: `requestReset()` sets `resetRequestedAt` only if absent;
  `resetState(record)` → `none | pending(untilTime) | ready` (12 hours);
  `cancelReset()` on a correct PIN; `setPin()` clears it.
- `changePin(current, next)`.
- **Done 2026-12-19.** API: `Pin.load()`, `check(pin, record)`,
  `set(pin, record)`, `change(current, next, record)`, `requestReset(record)`,
  `resetState(record)`, `lockedUntil()`, `isValidPin()`. Additions:
  `set()` refuses to replace an existing PIN unless a reset has finished its
  12-hour wait, so the "no current PIN" path can't be misused; the current PIN
  in Change PIN counts towards the lockout; a malformed PIN counts as a wrong
  attempt; PIN files with out-of-range iterations or a bad salt/hash are
  rejected (never overwritten); wrong-attempt counts are kept per account.
  Tested in headless Chrome (Web Crypto isn't in JavaScriptCore); hashing takes
  about 30 ms there.

### 5. Session controller (`session.js`, new) — the gate goes live
A small state machine that owns which screen is shown and when budget data may
render. States: `offline → signedOut → pinSetup | pinEntry → resolvingData →
migrationPrompt? → unlocked`, plus `locked(reason)`.
- Launch: `navigator.onLine` false → Offline. Otherwise → Sign in.
- After Google sign-in: `getAccount()`, then PIN, then resolve local data per
  the spec's launch flow (none / same owner / different owner → `wipeLocal()`
  before anything is rendered / no owner → Keep or discard).
- Keep: tag owner → merge Drive JSON if present (with `adoptByName`), else the
  legacy CSV → upload. The schema upgrade (uids) has already run in `initDb`.
  Discard: confirm → `wipeLocal()` → load from Drive.
- Forgot PIN: sign in again with the account chooser; if `permissionId`
  differs from the PIN screen's account, refuse and stay locked.
- Only `unlocked` calls the existing `loadMonth()`/`wireEvents()` path in `app.js`.
- `app.js` `boot()` becomes: register the service worker, then start the session
  controller. Move Drive/CSV sync code out of `app.js`.
- **Done 2026-12-19.** `session.js` runs the flow; `app.js` now only renders
  and edits (`App.start/rerender/reset`). Differences from the plan:
  - A basic `sync.js` was needed now (opening the budget merges with Drive and
    uploads; every change schedules a backup): single-flight, 1.5 s debounce,
    status line. Milestone 6 still adds retry/backoff, `flush()`, and locking
    on an unreadable file while unlocked.
  - Offline locking (the `offline` event → Offline screen; `online` → Sign in)
    is done here rather than in Milestone 7, since it was a few lines.
  - The page now starts locked on a spinner, so the budget never flashes.
  - The temporary CSV backup helpers were removed from `drive.js`/`db.js`;
    the old Connect/Disconnect Drive buttons are gone; footer text updated.
  - New months are now saved and backed up when created (before, a new month
    was only saved on the next edit).
  - Not yet: the Sign out button, inactivity timeout, token-expiry lock,
    Couldn't-back-up screen and multi-tab locking (Milestone 7).
- Tested end to end in headless Chrome with stand-ins for Google and Drive
  (12 simulated launches, real SQLite/IndexedDB/Web Crypto): AC 1–6, 8–11,
  13, 17, 19, 21–24 and 27 pass.

### 6. Backup after every change (`sync.js`, new)
- Replace `scheduleAutoBackup`/`runAutoBackup`/`syncWithDrive` in `app.js`.
- After each change: debounce ~1.5 s, then download → `mergeJson` → re-render
  if anything changed → upload. One upload at a time; a change during an upload
  queues another run.
- Retry with exponential backoff (e.g. 2 s, 4 s … capped at 60 s) for
  "other Drive error"; status shows "Backup failed — retrying".
- `flush()` → cancel the debounce and run a backup now; resolves only after a
  confirmed upload. Used by sign-out.
- `SchemaTooNew` or unparsable JSON → stop syncing, lock with the Error screen,
  never upload.
- **Done 2026-12-19.** As planned, plus: non-retryable errors while unlocked
  (offline, Google session gone, unreadable/newer file) go to the session
  controller via `Sync.setFatalHandler()` and lock without wiping; while
  `flush()` runs, background failures are left to its caller (sign-out). A
  merge that changes data no longer re-renders while the user is typing in a
  budget field: it waits until they leave the field (`app.js`).
  End-to-end tests added for retries, two devices on one account (AC 20,
  28–30), the typing guard, `flush()`, an unreadable file while open, and the
  network dropping mid-backup (AC 18): 49 checks across 14 launches pass.

### 7. Sign-out, inactivity and locks
- Sign-out (manual or timeout): `await sync.flush()` → on success `wipeLocal()`,
  clear token and in-memory state → Sign in. On failure → keep data, lock with
  the Couldn't back up screen.
- Inactivity: record `lastActivity` (in localStorage) on pointer, key and scroll
  events (throttled); check every 30 s and on `visibilitychange`/`focus`;
  > 15 min → sign-out flow.
- `offline` event while unlocked → lock immediately (Offline screen, DOM
  cleared). Don't wipe. `online` → Sign in screen (full sign-in required).
- Token expiry: before each Drive call, `refreshSilently()` if needed; if it
  fails → lock (no wipe) → full sign-in. Same account resumes with local data;
  a different account goes through the different-owner path.
- Popup blocked or cancelled → stay on Sign in with a message and "Try again".
- **Done 2026-12-19.** As planned (offline locking was already done in
  Milestone 5). Also: every lock drops the tab's in-memory database
  (`BudgetDB.closeLocal()`), so a locked tab holds no budget in memory;
  sign-out broadcasts on a `BroadcastChannel`, and other tabs that are unlocked
  or hold the data lock with "You signed out in another tab"; the last-activity
  time is shared across tabs; a failed silent refresh or a Drive 401 shows
  "Your Google session expired"; sign-out stops scheduled backups before its
  final `flush()`, and a merge never re-renders into a locked screen.
  Tested end to end: AC 14, 15, 16, session expiry, activity resetting the
  timer, and two tabs; 61 checks across 17 launches pass.

### 8. Service worker, docs and project notes
- `sw.js`: add `config.js`, `pin.js`, `session.js`, `sync.js` to `SHELL_FILES`,
  remove nothing still used, bump `CACHE_NAME` to `budget-ledger-v3`.
- `README.md`: rewrite Drive setup (Client ID goes in `config.js`; Authorized
  JavaScript origins = Pages origin + `http://localhost:8080`; no client
  secret; Testing mode + test users), describe sign-in + PIN, Forgot PIN and
  the manual Drive reset, and the Known limits from the spec.
- `AGENTS.md`: note the approved exception — the shell loads offline, but data
  is locked without a connection.
- **Done 2026-12-19.** `sw.js` caches every script `index.html` loads (checked
  automatically); `CACHE_NAME` is `budget-ledger-v4`. README rewritten (setup,
  using the app, upgrading, Drive files, known limits). `AGENTS.md` also now
  points to the spec for sign-in/PIN/backup rules and asks for a cache bump
  whenever app files change.

## Likely touch points
- [index.html](../index.html) — gate screens, header controls, removed CSV/Client ID UI, new script tags.
- [styles.css](../styles.css) — gate panels, PIN input, status states.
- [app.js](../app.js) — boot moves to the session controller; CSV handlers, settings modal and old sync removed; `afterDataChange` calls `sync`.
- [db.js](../db.js) — `uid`/`deleted` columns and upgrade, soft delete, JSON export/merge/replace by `uid`, wipe, owner tag, no auto-seed, CSV import/export removed.
- [drive.js](../drive.js) — config Client ID, account chooser, silent refresh, account identity, generic per-account JSON files, error types.
- [sw.js](../sw.js) — new shell files, cache version bump.
- [README.md](../README.md), [AGENTS.md](../AGENTS.md) — setup and the offline exception.
- New: `config.js`, `pin.js`, `session.js`, `sync.js`.

## Test plan
There is no test suite, so every criterion is a **manual check** in the browser
at `http://localhost:8080`. Useful tools: DevTools → Network → "Offline" to cut
the connection, Application → IndexedDB / Local Storage to inspect what's left,
drive.google.com to inspect and delete files, and a second browser profile (or
a second Google test user) for the two-account and two-device cases. To test
timeouts quickly, temporarily lower the 15-minute, 5-minute and 12-hour
constants (keep them in one place in code), then restore them.

| # | Acceptance criterion (from spec) | Test type | Notes |
|---|---|---|---|
| 1 | Offline launch → Offline screen, no data | manual | DevTools Offline, reload; check DOM has no ledger rows |
| 2 | Online launch → Sign in, no data | manual | Inspect DOM and the hidden `#app` |
| 3 | Account chooser always shown | manual | Browser already signed in to Google |
| 4 | First sign-in → Set PIN; `budget_pin.json` has no plain PIN | manual | Open the file in Drive |
| 5 | Correct PIN → Budget screen | manual | |
| 6 | 5 wrong PINs → Sign in, 5-min block, no data deleted | manual | Check IndexedDB still has data |
| 7 | PIN file deleted in Drive → Set PIN, data unchanged | manual | |
| 8 | Forgot PIN → `resetRequestedAt` set, stays locked, notice shown | manual | |
| 9 | Pending < 12 h → Enter PIN; repeat Forgot PIN doesn't change time | manual | Compare the value in Drive |
| 10 | Correct PIN during wait → reset cancelled + warning | manual | |
| 11 | Pending ≥ 12 h → Set PIN; data unchanged; request cleared | manual | Lowered constant or edit `resetRequestedAt` in the file |
| 12 | Pending reset applies on another device | manual | Second browser profile |
| 13 | Change → Drive updated within seconds | manual | Watch the status line and the file |
| 14 | Sign out online → Drive updated, IndexedDB wiped, Sign in shown | manual | IndexedDB database gone |
| 15 | 15 min idle (incl. background) → same as 14 | manual | Lowered constant; test with the tab hidden too |
| 16 | Sign out offline → data kept, hidden, "Couldn't back up" | manual | |
| 17 | Connection drops → Offline screen immediately, data hidden | manual | Toggle DevTools Offline while unlocked |
| 18 | Change before drop reaches Drive after next sign-in | manual | Change, then go offline before the debounce fires |
| 19 | Account B never sees A's data; A's wiped; B's loads | manual | Two Google test users |
| 20 | Same account, two devices, different categories → both in Drive | manual | Two browser profiles, same account |
| 21 | New account, no Drive data → current month, default categories | manual | Fresh test user |
| 22 | Pre-update data → Keep or discard shown first | manual | Load the old version, add data, then switch to the new build |
| 23 | Keep → merged with JSON or legacy CSV, uploaded; CSV unchanged | manual | Test once with a legacy CSV in Drive, once with an existing JSON |
| 24 | Discard + confirm → wiped, Drive data loaded | manual | |
| 25 | No CSV buttons or Client ID field | manual | |
| 26 | Client ID in `config.js`, no client secret in repo | manual | `git grep -i secret`, review `config.js` |
| 27 | Newer `schemaVersion` → error, locked, Drive file unmodified | manual | Edit the file in Drive; check its modified time stays the same |
| 28 | Delete on device 1 → gone on both, stays gone; `deleted: true` in Drive | manual | Two profiles; make further edits and sign in again to confirm it doesn't return |
| 29 | Rename on device 1 → new name on both, no duplicate, same `uid` | manual | Compare the `uid` in the Drive file before and after |
| 30 | Delete on 1, later edit on 2 → category back with device 2's values | manual | Device 2 must still show it (back up on 2 only after the edit) |
| 31 | Keep with matching pre-update data and Drive JSON → no duplicates | manual | Same old data on two profiles; Keep on one, upload; then Keep on the other |
| 32 | New category has a `uid`; deleted ones never in ledger or totals | manual | Inspect the Drive file; check totals after a delete |

## Risks & open questions
- **Two tabs of the app on one device:** the second tab keeps its in-memory
  database, so after sign-out wipes data in one tab, the other could write it
  back on its next change, or keep showing it. Milestone 5 should make sign-out
  and lock reach every open tab (e.g. a `BroadcastChannel`) so the others lock
  and drop their in-memory data. `wipeLocal()` already clears the store first,
  so a blocked database delete still leaves no data behind.
- **Clock skew between devices:** "newest `updated` wins" uses each device's
  clock, so a device with a wrong clock can win or lose merges it shouldn't.
  Accepted (same as today's CSV merge).
- **GIS behaviour to confirm early (Milestone 1):** that
  `prompt: 'select_account'` always shows the chooser, and that
  `prompt: ''` refreshes silently mid-session without a popup. If silent refresh
  shows UI, the expired-token path becomes "lock and sign in again" every hour.
- **Popups on iOS home-screen apps:** the GIS popup can be blocked or behave
  differently in a standalone PWA. Test on an installed iPhone app early.
- **Offline detection is imperfect:** `navigator.onLine` can say "online" on a
  network with no internet. Also treat a network-level Drive failure as offline
  (lock), not just as a backup error.
- **`beforeunload` can't finish an upload** — expected; the spec accepts leftover
  data handled at the next launch.
- **The 15-minute timer and 12-hour wait** depend on the device clock; a changed
  clock could shorten them. Accepted as part of the spec's known limits.
- **Rate limits:** download + upload on every change doubles Drive calls; the
  debounce should keep this well under quota for one user.

## Rollout notes
- Existing users get the Keep or discard prompt on first sign-in; their old
  `budget_backup.csv` stays in Drive untouched.
- Before deploying, the owner must put the real Client ID in `config.js` and add
  the Pages origin and `http://localhost:8080` to Authorized JavaScript origins.
- Bump the service-worker cache so installed apps pick up the new files.
