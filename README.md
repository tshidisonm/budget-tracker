# Budget Ledger PWA

A small installable web app for tracking a monthly budget, protected by
Google sign-in plus an app PIN, with your data stored in your own Google Drive.

- **Sign-in every time.** Opening the app asks you to sign in with Google
  (always showing Google's account chooser) and then enter a 6-digit PIN.
  Nothing is shown until both succeed.
- **Your data, your Drive.** The budget is saved to `budget_data.json`, a file
  the app creates in your Google Drive, after every change.
- **Nothing left behind.** While you're signed in, the app works from a real
  SQLite database in your browser ([sql.js](https://sql.js.org), WebAssembly,
  saved to IndexedDB). When you sign out — or after 15 minutes without
  activity — it backs up to Drive and then deletes the data from the device.

No server, no backend, no database to host — it's fully static, so it runs on
GitHub Pages.

## What's in this folder

```
index.html        – app shell, lock screens and budget screen
styles.css        – styling
config.js         – your Google OAuth Client ID (edit this)
session.js        – sign-in flow: Google → PIN → device data → budget; sign-out and locks
gate.js           – shows the lock screens and clears the budget from the page
pin.js            – app PIN: hashing, wrong-attempt lockout, Forgot PIN reset
sync.js           – backs up to budget_data.json in Drive after every change
drive.js          – Google sign-in (Google Identity Services) and Drive REST calls
db.js             – SQLite (sql.js) + IndexedDB storage, JSON export/merge
app.js            – budget screen: grouped item list, Paid, months, Budget / Debts switch
items.js          – the item edit sheet and the group sheet (with its comment)
debts.js          – Debts tab and the add/edit debt form
sw.js             – service worker (caches the app so it opens offline)
manifest.json     – PWA manifest
sql-wasm.js/.wasm – the SQLite WebAssembly engine (self-hosted, no CDN)
icons/            – app icons
specs/            – specs: sign-in + Drive storage (with its plan), debts, budget screen
```

## 1. Create a Google Client ID (required, ~5 minutes)

The app can't be used without this. You create your own credentials, free and
tied to your Google account, so only you control access.

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create
   a project (or reuse one).
2. **APIs & Services → Library** → search "Google Drive API" → **Enable**.
3. **APIs & Services → OAuth consent screen**:
   - User type: External (or Internal for a Google Workspace org).
   - Fill in the app name and your email. You can leave it in **Testing** mode:
     add every Google account that should be able to sign in under
     **Test users**. Nobody else can sign in.
4. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins** — add exactly these (no trailing slash,
     no path):
     - your GitHub Pages origin, e.g. `https://<your-username>.github.io`
     - `http://localhost:8080` for local development
   - Create, then copy the **Client ID** (looks like
     `1234567890-abc.apps.googleusercontent.com`).
5. Put it in [config.js](config.js):

   ```js
   window.BudgetConfig = Object.freeze({
     googleClientId: '1234567890-abc.apps.googleusercontent.com'
   });
   ```

**Is it safe to commit the Client ID to a public repo?** Yes. A Client ID is
public by design — every site with a "Sign in with Google" button sends it to
visitors' browsers. What protects it is the list of authorized origins: Google
refuses sign-in from any other site. **Never commit a client secret** — this
app signs in entirely in the browser and doesn't use one.

**Scope used:** `drive.file` — the app can only see and change files it created
itself (`budget_data.json`, `budget_pin.json`). It cannot browse, read, or
touch the rest of your Drive.

## 2. Deploy to GitHub Pages

1. Push everything in this folder to a GitHub repo (the repo root or a `/docs`
   folder; keep the files together — all paths are relative).
2. In the repo: **Settings → Pages → Source**, pick the branch and folder, save.
3. The app will be live at `https://<your-username>.github.io/<repo-name>/`.
4. Open it on your phone and use "Add to Home Screen" (iOS Safari) or the
   install prompt (Android Chrome) to install it.

When you change any app file, bump `CACHE_NAME` in [sw.js](sw.js) so installed
copies pick up the new version.

## Using the app

- **First sign-in:** sign in with Google, then choose a 6-digit PIN (entered
  twice). The PIN works on all your devices.
- **Every launch:** Google sign-in, then your PIN. 5 wrong PINs send you back to
  the Google sign-in screen and block PIN entry on that device for 5 minutes.
- **Change PIN:** ⚙ settings → **Change PIN** (needs your current PIN).
- **Forgot PIN:** tap **Forgot PIN?** and sign in with Google again (same
  account). The budget stays locked for **12 hours**; after that, the next
  sign-in lets you set a new PIN, and your budget is kept. If you remember your
  PIN in the meantime, entering it cancels the reset, and the app tells you a
  reset was requested — useful if it wasn't you.
- **Sign out:** the **Sign out** button backs up to Drive and then deletes the
  data from the device. If Drive can't be reached, the data is kept (and hidden)
  until your next sign-in, and you'll see **Couldn't back up**.
- **Automatic sign-out:** after 15 minutes without taps, typing or scrolling —
  including time the app spent in the background.
- **Offline:** the app still opens, but the budget stays locked until you're
  back online and signed in. If the connection drops while you're using it, the
  app locks immediately; changes that hadn't reached Drive yet are kept on the
  device and uploaded after your next sign-in.
- **Google session expiry:** Google sign-ins last about an hour. If the app
  can't renew it quietly (browsers often block this), it locks and asks you to
  sign in again. Your data is kept.
- **Budget list:** tap an item's round **✓** when you've paid it. Its Actual
  becomes its Planned amount and the row greys out. To undo, press and hold
  the row (or tap the filled ✓) and choose **Mark as not paid**. Tap an item to
  edit its name, amounts or group, or to delete it. **+ Add item** is at the
  bottom.
- **Groups:** choose **+ New group…** in an item's sheet to make one (for
  example "Fixed bills" or "Car"). Each group gets a heading with its subtotal.
  Tap a heading to collapse or expand the group (this device remembers it);
  tap its **✎** to rename, move or delete the group. Items without a group are
  under **Other**.
- **Comments:** tap a group's **✎** (Other too) and type in **Comment for
  <month>** to leave a note for that month, such as "Rent went up by R500". It
  shows under the heading. Each month has its own comments, and new months
  start without any. Empty the box to remove one. See `specs/group-comments.md`.
- **New months** copy the month before: same items, Planned amounts, groups
  and income, with nothing paid yet. Use **›** to go to (or create) the next
  month.
- **Income is hidden** until you tap **Show** next to it; Remaining is hidden
  with it. Both are hidden again whenever the app locks.
- **Debts:** open the **Debts** tab and tap **+ Add debt** (name, current
  balance, monthly payment). Each debt gets a repayment line, tagged **Debt**,
  in the current month and in every new month. Whatever you enter as **Actual**
  on that line comes off the balance. Tap a debt to rename it, change its
  payment, correct its balance from your statement, or delete it. A debt at R0
  shows **Paid off** and stops getting new lines. Interest isn't calculated.
  See `specs/debts.md`.
- **Several devices on one account** work together: before every backup the
  app merges in the Drive copy, and the newest change to each month and each
  category wins — including deletes and renames.
- **Several Google accounts on one device:** each sees only their own budget.
  If someone else's leftover data is on the device, it is deleted, unseen, when
  you sign in.

## Upgrading from the version without sign-in

On your first sign-in after updating, if the device still has your budget, the
app asks: **Keep it for you@example.com, or discard it?**

- **Keep** combines it with that account's `budget_data.json` — or, if there
  isn't one yet, with your old `budget_backup.csv` backup if it's in Drive — and
  uploads the result as `budget_data.json`.
- **Discard** (after a second confirmation) deletes it from the device and loads
  your data from Drive.

The old `budget_backup.csv` in Drive is left untouched; delete it yourself when
you no longer need it. The manual CSV export/import buttons have been removed.

## Files in your Google Drive

**`budget_data.json`** — the budget:

```json
{
  "schemaVersion": 4,
  "exportedAt": 1766140800000,
  "groups": [
    { "uid": "5e0c2a91-…", "name": "Fixed bills", "sortOrder": 0, "updated": 1766140800000 }
  ],
  "debts": [
    { "uid": "c0a8e7d2-…", "name": "Car loan", "openingBalance": 85000,
      "monthlyPayment": 3500, "updated": 1766140800000 }
  ],
  "months": [
    {
      "yearMonth": "2026-12",
      "income": 20000,
      "updated": 1766140800000,
      "categories": [
        { "uid": "3f2b9c1e-…", "name": "Rent", "planned": 7000, "actual": 7000,
          "sortOrder": 0, "updated": 1766140800000, "groupUid": "5e0c2a91-…",
          "paid": true, "actualBeforePaid": 0 },
        { "uid": "a91d0e57-…", "name": "Gym", "planned": 0, "actual": 0,
          "sortOrder": 1, "updated": 1766141000000, "deleted": true },
        { "uid": "6d1f4b2a-…", "name": "Car loan", "planned": 3500, "actual": 3500,
          "sortOrder": 2, "updated": 1766140800000, "debtUid": "c0a8e7d2-…" }
      ],
      "notes": [
        { "group": "5e0c2a91-…", "text": "Rent went up by R500", "updated": 1766140800000 },
        { "group": null, "text": "", "updated": 1766141000000 }
      ]
    }
  ]
}
```

Each category has a permanent `uid`. Deleted categories stay as records with
`"deleted": true`, so a delete syncs to your other devices instead of coming
back. Debts work the same way. A repayment line carries its debt's `debtUid`,
and a debt's balance is `openingBalance` minus the `actual` on its lines, so
it is never stored. Groups work the same way, and a paid item keeps the Actual
from before it was marked (`actualBeforePaid`) so un-marking can restore it.
Each month's `notes` are its group comments (`"group": null` is Other); a
removed comment stays as empty text so the removal syncs. Format 2 added
debts, format 3 added groups and Paid, and format 4 added comments. Older files load
fine. If the file can't be read, or was written by a newer version of the app,
the app shows an error and never overwrites it.

**`budget_pin.json`** — a salted hash of your PIN (PBKDF2-SHA-256), never the
PIN itself. While a Forgot PIN reset is pending it also has `resetRequestedAt`.
**Deleting this file resets your PIN** (without the 12-hour wait): the next
sign-in asks you to choose a new one. Your budget is not affected.

## Known limits

- **The PIN protects the app, not your Google account.** Anyone who can use the
  device's signed-in Google session could open drive.google.com and download
  `budget_data.json`, or delete `budget_pin.json` to skip the 12-hour wait. On a
  shared device, sign out of Google in that browser, or use a private window or
  a separate browser profile.
- **While signed in, data on the device is not encrypted** (it's in the
  browser's IndexedDB). If the app is closed without signing out, it stays there
  — hidden by the app — until the next sign-in.
- **The 12-hour wait only delays a determined person** who keeps the device and
  its Google session that long without you entering your PIN.
- **The wrong-PIN counter is kept on the device**, so clearing the site's data
  resets it.
- **Merges trust each device's clock.** A device with a badly wrong clock can
  win or lose merges it shouldn't.

## Local development

Because the app uses a service worker and WebAssembly, serve it rather than
opening `index.html` as a file:

```
python3 -m http.server 8080
```

then open `http://localhost:8080` (it must be listed under Authorized JavaScript
origins for sign-in to work). There is no build step and no test suite; the
spec in `specs/` lists the acceptance criteria to check by hand.
