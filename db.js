// db.js — SQLite-in-browser (sql.js/WASM) with IndexedDB persistence.
// The database lives on-device while signed in. We keep a single binary blob
// of the SQLite file in IndexedDB and reload it on every page load.
//
// Categories carry a permanent random `uid` and are never hard-deleted:
// deleting sets `deleted = 1` (a deletion record), so merges with the copy in
// Google Drive match by uid and the newest change — including a delete — wins.
// See specs/google-signin-drive-json.md, "Merge rules".
//
// Debts (specs/debts.md) work the same way: a permanent uid, deletion records,
// newest change wins. A category with a `debt_uid` is that debt's repayment
// line for its month; a debt's balance is its opening balance minus the Actual
// on all its live lines, worked out on demand and never stored.

const IDB_NAME = 'budget-ledger-db';
const IDB_STORE = 'sqlite';
const IDB_KEY = 'main';
const IDB_OWNER_KEY = 'owner';

const SUPPORTED_SCHEMA = 2; // 2 added debts; version 1 files are still read

const DEFAULT_CATEGORIES = [
  ['Housing (rent / room-share)', 6000, 0],
  ['Transport', 2000, 0],
  ['Food & groceries', 2500, 0],
  ['Insurance / medical aid', 1500, 0],
  ['Utilities, phone, data', 800, 0],
  ['Savings & investing', 5500, 0],
  ['Discretionary / fun', 1700, 0]
];

const CATEGORY_FIELDS = new Set(['planned', 'actual']);

let SQL = null;
let db = null;
let idbConn = null;

// kind: 'schemaTooNew' – written by a newer version of the app
//       'invalid'      – not a budget document this app understands
class DataFormatError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = 'DataFormatError';
    this.kind = kind;
  }
}

function newUid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---- IndexedDB ----------------------------------------------------------

function openIdb() {
  if (idbConn) return Promise.resolve(idbConn);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => {
      idbConn = req.result;
      // Another tab is deleting the database (sign-out there): let it.
      idbConn.onversionchange = () => {
        idbConn.close();
        idbConn = null;
      };
      resolve(idbConn);
    };
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const idb = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result === undefined ? null : req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const idb = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbClear() {
  const idb = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ---- Setup --------------------------------------------------------------

function currentYearMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function loadSql() {
  if (!SQL) SQL = await initSqlJs({ locateFile: () => 'sql-wasm.wasm' });
  return SQL;
}

function createTables() {
  db.run(`
    CREATE TABLE months (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year_month TEXT UNIQUE NOT NULL,
      income REAL NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month_id INTEGER NOT NULL,
      uid TEXT NOT NULL,
      name TEXT NOT NULL,
      planned REAL NOT NULL DEFAULT 0,
      actual REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0,
      debt_uid TEXT,
      FOREIGN KEY (month_id) REFERENCES months(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX categories_uid ON categories(uid);
  `);
  createDebtsTable();
}

function createDebtsTable() {
  db.run(`
    CREATE TABLE IF NOT EXISTS debts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      opening_balance REAL NOT NULL DEFAULT 0,
      monthly_payment REAL NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0
    );
  `);
}

// Opens the saved database, upgrading it if it predates the current schema.
// With nothing saved, creates an empty one; seedIfEmpty also adds the current
// month with the default categories (today's first-run behaviour). The
// sign-in flow passes false and seeds only when Drive has no data either.
async function initDb({ seedIfEmpty = true } = {}) {
  await loadSql();
  const saved = await idbGet(IDB_KEY);
  if (saved) {
    db = new SQL.Database(new Uint8Array(saved));
    if (migrateSchema()) await persist();
  } else {
    db = new SQL.Database();
    createTables();
    if (seedIfEmpty) seedMonth(currentYearMonth(), 20000, DEFAULT_CATEGORIES);
    await persist();
  }
  return db;
}

// Upgrades databases created by older versions. Returns true if it changed
// anything.
//  - `updated` timestamps (added with CSV sync): existing rows get a current
//    stamp so they win ties against legacy CSVs that carry none.
//  - `uid` and `deleted` (added with Drive JSON sync): every existing category
//    gets a permanent uid.
//  - `debt_uid` and the `debts` table (added with debts).
function migrateSchema() {
  let changed = false;
  const monthCols = query('PRAGMA table_info(months)').map((r) => r.name);
  if (!monthCols.includes('updated')) {
    run('ALTER TABLE months ADD COLUMN updated INTEGER NOT NULL DEFAULT 0');
    run('UPDATE months SET updated = ? WHERE updated = 0', [Date.now()]);
    changed = true;
  }
  const catCols = query('PRAGMA table_info(categories)').map((r) => r.name);
  if (!catCols.includes('updated')) {
    run('ALTER TABLE categories ADD COLUMN updated INTEGER NOT NULL DEFAULT 0');
    run('UPDATE categories SET updated = ? WHERE updated = 0', [Date.now()]);
    changed = true;
  }
  if (!catCols.includes('uid')) {
    run('ALTER TABLE categories ADD COLUMN uid TEXT');
    changed = true;
  }
  if (!catCols.includes('deleted')) {
    run('ALTER TABLE categories ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0');
    changed = true;
  }
  if (!catCols.includes('debt_uid')) {
    run('ALTER TABLE categories ADD COLUMN debt_uid TEXT');
    changed = true;
  }
  if (!query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'debts'").length) {
    createDebtsTable();
    changed = true;
  }
  const missing = query('SELECT id FROM categories WHERE uid IS NULL');
  missing.forEach((r) => run('UPDATE categories SET uid = ? WHERE id = ?', [newUid(), r.id]));
  if (missing.length) changed = true;
  run('CREATE UNIQUE INDEX IF NOT EXISTS categories_uid ON categories(uid)');
  return changed;
}

function seedMonth(yearMonth, income, categories) {
  const ts = Date.now();
  db.run('INSERT INTO months (year_month, income, updated) VALUES (?, ?, ?)', [yearMonth, income, ts]);
  const monthId = lastInsertId();
  categories.forEach(([name, planned, actual], i) => {
    db.run(
      'INSERT INTO categories (month_id, uid, name, planned, actual, sort_order, updated) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [monthId, newUid(), name, planned, actual, i, ts]
    );
  });
  return monthId;
}

async function persist() {
  if (!db) return;
  await idbSet(IDB_KEY, db.export());
}

function query(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function run(sql, params = []) {
  db.run(sql, params);
}

function lastInsertId() {
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
}

// ---- Device data: presence, owner, wipe --------------------------------

// True when this device holds a saved budget database.
async function hasLocalData() {
  return (await idbGet(IDB_KEY)) !== null;
}

// The Google account that owns the local data: { id, email }, or null for
// data saved before sign-in existed (or no data at all).
async function getOwner() {
  return idbGet(IDB_OWNER_KEY);
}

async function setOwner({ id, email }) {
  await idbSet(IDB_OWNER_KEY, { id, email });
}

// Drops the in-memory copy without saving (everything is already saved on
// every change). Used when the app locks, so a locked tab holds no budget in
// memory; signing in again reopens it from IndexedDB.
function closeLocal() {
  if (db) {
    db.close();
    db = null;
  }
}

// Removes the budget and its owner tag from this device: the in-memory
// database and the IndexedDB database. The store is cleared first, so the data
// is gone even if another open tab delays deleting the database itself.
async function wipeLocal() {
  if (db) {
    db.close();
    db = null;
  }
  await idbClear();
  if (idbConn) {
    idbConn.close();
    idbConn = null;
  }
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(IDB_NAME);
    req.onsuccess = () => resolve();
    req.onblocked = () => resolve(); // already cleared; deletion finishes when other tabs close
    req.onerror = () => reject(req.error);
  });
}

// ---- Public data API -------------------------------------------------

function listMonths() {
  return query('SELECT id, year_month, income FROM months ORDER BY year_month DESC');
}

// Returns the month, creating it with the default categories if needed.
// `created: true` means the caller must save() and back up the change.
function getOrCreateMonth(yearMonth) {
  const rows = query('SELECT id, year_month, income FROM months WHERE year_month = ?', [yearMonth]);
  if (rows.length) return rows[0];
  const monthId = seedMonth(yearMonth, 20000, DEFAULT_CATEGORIES);
  // A new month gets a repayment line for each active (not paid off) debt.
  listDebts()
    .filter((d) => !d.paidOff)
    .forEach((d) => addDebtLine(monthId, d.uid, d.name, d.monthly_payment));
  return { id: monthId, year_month: yearMonth, income: 20000, created: true };
}

function findMonth(yearMonth) {
  return query('SELECT id, year_month, income FROM months WHERE year_month = ?', [yearMonth])[0] || null;
}

function isOpen() {
  return db !== null;
}

function getMonthData(monthId) {
  const month = query('SELECT id, year_month, income FROM months WHERE id = ?', [monthId])[0];
  // `debt` is the uid of the line's debt, or null for an ordinary category
  // (including a line whose debt was deleted or is unknown).
  const categories = query(
    `SELECT c.id, c.name, c.planned, c.actual, c.sort_order, d.uid AS debt
       FROM categories c
       LEFT JOIN debts d ON d.uid = c.debt_uid AND d.deleted = 0
      WHERE c.month_id = ? AND c.deleted = 0
      ORDER BY c.sort_order, c.id`,
    [monthId]
  );
  return { month, categories };
}

async function updateIncome(monthId, income) {
  run('UPDATE months SET income = ?, updated = ? WHERE id = ?', [income, Date.now(), monthId]);
  await persist();
}

async function updateCategory(catId, field, value) {
  if (!CATEGORY_FIELDS.has(field)) throw new Error(`Unknown category field: ${field}`);
  run(`UPDATE categories SET ${field} = ?, updated = ? WHERE id = ?`, [value, Date.now(), catId]);
  await persist();
}

async function addCategory(monthId, name) {
  const maxRow = query('SELECT COALESCE(MAX(sort_order), -1) AS m FROM categories WHERE month_id = ?', [monthId]);
  const nextOrder = (maxRow[0]?.m ?? -1) + 1;
  run(
    'INSERT INTO categories (month_id, uid, name, planned, actual, sort_order, updated) VALUES (?, ?, ?, 0, 0, ?, ?)',
    [monthId, newUid(), name, nextOrder, Date.now()]
  );
  await persist();
}

// Keeps a deletion record instead of removing the row, so the delete syncs.
async function deleteCategory(catId) {
  run('UPDATE categories SET deleted = 1, updated = ? WHERE id = ?', [Date.now(), catId]);
  await persist();
}

async function renameCategory(catId, name) {
  run('UPDATE categories SET name = ?, updated = ? WHERE id = ?', [name, Date.now(), catId]);
  await persist();
}

// ---- Debts (specs/debts.md) ----------------------------------------------

function nextSortOrder(monthId) {
  return query('SELECT COALESCE(MAX(sort_order), -1) AS m FROM categories WHERE month_id = ?', [monthId])[0].m + 1;
}

function addDebtLine(monthId, debtUid, name, planned) {
  run(
    'INSERT INTO categories (month_id, uid, name, planned, actual, sort_order, updated, debt_uid) VALUES (?, ?, ?, ?, 0, ?, ?, ?)',
    [monthId, newUid(), name, planned, nextSortOrder(monthId), Date.now(), debtUid]
  );
}

// Live debts with their balances: active ones first, then paid off; oldest
// first within each group.
function listDebts() {
  const rows = query(
    `SELECT d.id, d.uid, d.name, d.opening_balance, d.monthly_payment,
            d.opening_balance - COALESCE(
              (SELECT SUM(c.actual) FROM categories c WHERE c.debt_uid = d.uid AND c.deleted = 0), 0
            ) AS balance
       FROM debts d
      WHERE d.deleted = 0
      ORDER BY d.id`
  );
  rows.forEach((d) => {
    d.balance = Math.round(d.balance * 100) / 100;
    d.paidOff = d.balance <= 0;
  });
  return rows.filter((d) => !d.paidOff).concat(rows.filter((d) => d.paidOff));
}

function findDebt(uid) {
  return listDebts().find((d) => d.uid === uid) || null;
}

// Sum of the balances of debts that aren't paid off.
function totalOwed() {
  return listDebts().reduce((s, d) => s + (d.paidOff ? 0 : d.balance), 0);
}

function paidSoFar(uid) {
  return query(
    'SELECT COALESCE(SUM(actual), 0) AS p FROM categories WHERE debt_uid = ? AND deleted = 0',
    [uid]
  )[0].p;
}

// Live lines of a debt in the current calendar month and later months.
function currentAndLaterLines(uid) {
  return query(
    `SELECT c.id, c.actual FROM categories c JOIN months m ON m.id = c.month_id
      WHERE c.debt_uid = ? AND c.deleted = 0 AND m.year_month >= ?`,
    [uid, currentYearMonth()]
  );
}

// Adds a debt, and its line to the current calendar month if that month
// exists. Returns the new debt's uid.
async function addDebt({ name, balance, monthlyPayment }) {
  const uid = newUid();
  run(
    'INSERT INTO debts (uid, name, opening_balance, monthly_payment, updated) VALUES (?, ?, ?, ?, ?)',
    [uid, name, balance, monthlyPayment, Date.now()]
  );
  const month = findMonth(currentYearMonth());
  if (month && balance > 0) addDebtLine(month.id, uid, name, monthlyPayment);
  await persist();
  return uid;
}

// Edits a debt. `balance` is the corrected current balance: the opening
// balance is set so the payments recorded so far bring it to that figure.
// Renaming also renames its lines in the current and later months. Returns
// false if the debt no longer exists (deleted on another device).
async function updateDebt(uid, { name, balance, monthlyPayment }) {
  const debt = findDebt(uid);
  if (!debt) return false;
  const now = Date.now();
  run(
    'UPDATE debts SET name = ?, opening_balance = ?, monthly_payment = ?, updated = ? WHERE uid = ?',
    [name, balance + paidSoFar(uid), monthlyPayment, now, uid]
  );
  if (name !== debt.name) {
    currentAndLaterLines(uid).forEach((l) => {
      run('UPDATE categories SET name = ?, updated = ? WHERE id = ?', [name, now, l.id]);
    });
  }
  await persist();
  return true;
}

// Deletes a debt (keeping a deletion record). Its lines in the current and
// later months are deleted if nothing was paid on them; every other line stays
// as an ordinary category.
async function deleteDebt(uid) {
  const now = Date.now();
  run('UPDATE debts SET deleted = 1, updated = ? WHERE uid = ?', [now, uid]);
  currentAndLaterLines(uid).forEach((l) => {
    if (Number(l.actual) === 0) run('UPDATE categories SET deleted = 1, updated = ? WHERE id = ?', [now, l.id]);
  });
  run('UPDATE categories SET debt_uid = NULL, updated = ? WHERE debt_uid = ? AND deleted = 0', [now, uid]);
  await persist();
}

// ---- Drive JSON document (budget_data.json) --------------------------

// Throws DataFormatError unless doc is a budget document this version can
// read. Never upload over a document that fails this check.
function validateDoc(doc) {
  if (!doc || typeof doc !== 'object' || typeof doc.schemaVersion !== 'number') {
    throw new DataFormatError('invalid', 'Not a budget data file.');
  }
  if (doc.schemaVersion > SUPPORTED_SCHEMA) {
    throw new DataFormatError(
      'schemaTooNew',
      `This budget was saved by a newer version of the app (format ${doc.schemaVersion}).`
    );
  }
  if (!Array.isArray(doc.months)) throw new DataFormatError('invalid', 'Budget data has no months.');
  if (doc.debts !== undefined) {
    if (!Array.isArray(doc.debts)) throw new DataFormatError('invalid', 'Budget data has malformed debts.');
    const debtUids = new Set();
    for (const d of doc.debts) {
      if (!d || typeof d.uid !== 'string' || !d.uid || typeof d.name !== 'string') {
        throw new DataFormatError('invalid', 'Budget data has a malformed debt.');
      }
      if (debtUids.has(d.uid)) throw new DataFormatError('invalid', 'Budget data has a duplicate debt id.');
      debtUids.add(d.uid);
    }
  }
  const uids = new Set();
  for (const m of doc.months) {
    if (!m || typeof m.yearMonth !== 'string' || !/^\d{4}-\d{2}$/.test(m.yearMonth) || !Array.isArray(m.categories)) {
      throw new DataFormatError('invalid', 'Budget data has a malformed month.');
    }
    for (const c of m.categories) {
      if (!c || typeof c.uid !== 'string' || !c.uid || typeof c.name !== 'string') {
        throw new DataFormatError('invalid', `Budget data has a malformed category in ${m.yearMonth}.`);
      }
      if (uids.has(c.uid)) throw new DataFormatError('invalid', 'Budget data has a duplicate category id.');
      uids.add(c.uid);
    }
  }
}

function num(v) {
  return Number(v) || 0;
}

function exportJson() {
  const months = query('SELECT id, year_month, income, updated FROM months ORDER BY year_month');
  const cats = query(
    'SELECT month_id, uid, name, planned, actual, sort_order, updated, deleted, debt_uid FROM categories ORDER BY sort_order, id'
  );
  const debts = query(
    'SELECT uid, name, opening_balance, monthly_payment, updated, deleted FROM debts ORDER BY id'
  ).map((d) => {
    const out = {
      uid: d.uid,
      name: d.name,
      openingBalance: d.opening_balance,
      monthlyPayment: d.monthly_payment,
      updated: d.updated
    };
    if (d.deleted) out.deleted = true;
    return out;
  });
  const byMonth = new Map(months.map((m) => [m.id, []]));
  for (const c of cats) {
    const out = {
      uid: c.uid,
      name: c.name,
      planned: c.planned,
      actual: c.actual,
      sortOrder: c.sort_order,
      updated: c.updated
    };
    if (c.deleted) out.deleted = true;
    if (c.debt_uid) out.debtUid = c.debt_uid;
    byMonth.get(c.month_id)?.push(out);
  }
  return {
    schemaVersion: SUPPORTED_SCHEMA,
    exportedAt: Date.now(),
    debts,
    months: months.map((m) => ({
      yearMonth: m.year_month,
      income: m.income,
      updated: m.updated,
      categories: byMonth.get(m.id)
    }))
  };
}

// Replaces the local database with the contents of a Drive document.
async function replaceFromJson(doc) {
  validateDoc(doc);
  await loadSql();
  if (db) db.close();
  db = new SQL.Database();
  createTables();
  for (const m of doc.months) {
    run('INSERT INTO months (year_month, income, updated) VALUES (?, ?, ?)', [m.yearMonth, num(m.income), num(m.updated)]);
    const monthId = lastInsertId();
    for (const c of m.categories) insertCategoryFromDoc(monthId, c);
  }
  for (const d of doc.debts || []) insertDebtFromDoc(d);
  await persist();
}

function debtUidOf(c) {
  return typeof c.debtUid === 'string' && c.debtUid ? c.debtUid : null;
}

function insertCategoryFromDoc(monthId, c) {
  run(
    'INSERT INTO categories (month_id, uid, name, planned, actual, sort_order, updated, deleted, debt_uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [monthId, c.uid, c.name, num(c.planned), num(c.actual), num(c.sortOrder), num(c.updated), c.deleted ? 1 : 0, debtUidOf(c)]
  );
}

function insertDebtFromDoc(d) {
  run(
    'INSERT INTO debts (uid, name, opening_balance, monthly_payment, updated, deleted) VALUES (?, ?, ?, ?, ?, ?)',
    [d.uid, d.name, num(d.openingBalance), num(d.monthlyPayment), num(d.updated), d.deleted ? 1 : 0]
  );
}

function debtKey(name, openingBalance, monthlyPayment, deleted) {
  return JSON.stringify([name, openingBalance, monthlyPayment, deleted ? 1 : 0]);
}

// Deterministic tie-break when both sides have the same `updated` but
// different values, so every device settles on the same result.
function remoteWins(remoteUpdated, localUpdated, remoteKey, localKey) {
  if (remoteUpdated !== localUpdated) return remoteUpdated > localUpdated;
  return remoteKey > localKey;
}

function catKey(name, planned, actual, sortOrder, deleted, debtUid) {
  return JSON.stringify([name, planned, actual, sortOrder, deleted ? 1 : 0, debtUid || null]);
}

// Merges a Drive document into the local database (spec "Merge rules"):
// months by yearMonth, categories and debts by uid; the newer `updated` wins
// the whole row, including its deleted state; rows on one side only are added.
//
// adoptByName (migration only): a local category whose uid isn't in the doc,
// but whose month and name match a doc category not otherwise matched, takes
// that category's uid — so pre-update data isn't duplicated.
async function mergeJson(doc, { adoptByName = false } = {}) {
  validateDoc(doc);
  const stats = { monthsAdded: 0, categoriesAdded: 0, cellsUpdated: 0, debtsAdded: 0 };

  const localDebts = new Map(
    query('SELECT id, uid, name, opening_balance, monthly_payment, updated, deleted FROM debts').map((d) => [d.uid, d])
  );
  for (const d of doc.debts || []) {
    const local = localDebts.get(d.uid);
    if (!local) {
      insertDebtFromDoc(d);
      stats.debtsAdded++;
      continue;
    }
    const remoteKey = debtKey(d.name, num(d.openingBalance), num(d.monthlyPayment), d.deleted);
    const localKey = debtKey(local.name, local.opening_balance, local.monthly_payment, local.deleted);
    const updated = num(d.updated);
    if (remoteKey === localKey && updated === local.updated) continue;
    if (remoteWins(updated, local.updated, remoteKey, localKey)) {
      run(
        'UPDATE debts SET name = ?, opening_balance = ?, monthly_payment = ?, updated = ?, deleted = ? WHERE id = ?',
        [d.name, num(d.openingBalance), num(d.monthlyPayment), updated, d.deleted ? 1 : 0, local.id]
      );
      stats.cellsUpdated++;
    }
  }

  const localMonths = new Map();
  query('SELECT id, year_month, income, updated FROM months').forEach((m) => localMonths.set(m.year_month, m));

  for (const m of doc.months) {
    const income = num(m.income);
    const updated = num(m.updated);
    const local = localMonths.get(m.yearMonth);
    if (!local) {
      run('INSERT INTO months (year_month, income, updated) VALUES (?, ?, ?)', [m.yearMonth, income, updated]);
      localMonths.set(m.yearMonth, { id: lastInsertId(), year_month: m.yearMonth, income, updated });
      stats.monthsAdded++;
    } else if (
      (updated !== local.updated || income !== local.income) &&
      remoteWins(updated, local.updated, String(income), String(local.income))
    ) {
      run('UPDATE months SET income = ?, updated = ? WHERE id = ?', [income, updated, local.id]);
      stats.cellsUpdated++;
    }
  }

  const localCats = query(
    'SELECT id, month_id, uid, name, planned, actual, sort_order, updated, deleted, debt_uid FROM categories'
  );
  const byUid = new Map(localCats.map((c) => [c.uid, c]));

  if (adoptByName) {
    const docUids = new Set(doc.months.flatMap((m) => m.categories.map((c) => c.uid)));
    for (const m of doc.months) {
      const monthId = localMonths.get(m.yearMonth).id;
      for (const c of m.categories) {
        if (byUid.has(c.uid)) continue;
        const match = localCats.find(
          (l) => l.month_id === monthId && l.name === c.name && !docUids.has(l.uid) && !l.adopted
        );
        if (!match) continue;
        run('UPDATE categories SET uid = ? WHERE id = ?', [c.uid, match.id]);
        byUid.delete(match.uid);
        match.uid = c.uid;
        match.adopted = true;
        byUid.set(c.uid, match);
      }
    }
  }

  for (const m of doc.months) {
    const monthId = localMonths.get(m.yearMonth).id;
    for (const c of m.categories) {
      const local = byUid.get(c.uid);
      if (!local) {
        insertCategoryFromDoc(monthId, c);
        stats.categoriesAdded++;
        continue;
      }
      const remoteKey = catKey(c.name, num(c.planned), num(c.actual), num(c.sortOrder), c.deleted, debtUidOf(c));
      const localKey = catKey(local.name, local.planned, local.actual, local.sort_order, local.deleted, local.debt_uid);
      const updated = num(c.updated);
      if (remoteKey === localKey && updated === local.updated) continue;
      if (remoteWins(updated, local.updated, remoteKey, localKey)) {
        run(
          'UPDATE categories SET name = ?, planned = ?, actual = ?, sort_order = ?, updated = ?, deleted = ?, debt_uid = ? WHERE id = ?',
          [c.name, num(c.planned), num(c.actual), num(c.sortOrder), updated, c.deleted ? 1 : 0, debtUidOf(c), local.id]
        );
        stats.cellsUpdated++;
      }
    }
  }

  await persist();
  stats.changed = stats.monthsAdded + stats.categoriesAdded + stats.cellsUpdated + stats.debtsAdded > 0;
  return stats;
}

// ---- Legacy CSV ----------------------------------------------------------

// Merges a legacy budget_backup.csv into the local database. CSV rows have no
// uid, so categories match by (month, name), preferring a live row over a
// deletion record; unmatched rows become new categories with new uids. When
// both sides have a row, the newer `updated` wins (a newer CSV row brings a
// deleted category back). CSVs from before timestamps existed can only add
// brand-new months/categories, never overwrite existing data.
async function mergeRemoteCsv(text) {
  const lines = text.trim().split('\n');
  if (!lines.length || !lines[0].trim()) {
    return { monthsAdded: 0, categoriesAdded: 0, cellsUpdated: 0, changed: false };
  }
  const header = lines[0].split(',').map((h) => h.trim());
  const idx = (name) => header.indexOf(name);
  const hasTimestamps = idx('m_updated') !== -1 && idx('c_updated') !== -1;
  const stats = { monthsAdded: 0, categoriesAdded: 0, cellsUpdated: 0 };

  const localMonths = new Map();
  query('SELECT id, year_month, income, updated FROM months').forEach((m) => localMonths.set(m.year_month, m));
  const ymById = new Map([...localMonths.values()].map((m) => [m.id, m.year_month]));
  const localCats = new Map();
  query('SELECT id, month_id, name, planned, actual, updated, deleted FROM categories ORDER BY deleted DESC').forEach((c) => {
    // Live rows are visited last, so they win the key over deletion records.
    localCats.set(ymById.get(c.month_id) + '\u0000' + c.name, c);
  });

  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cells = splitCsvLine(lines[i]);
    const yearMonth = cells[idx('year_month')];
    const income = parseFloat(cells[idx('income')]) || 0;
    const category = cells[idx('category')];
    const planned = parseFloat(cells[idx('planned')]) || 0;
    const actual = parseFloat(cells[idx('actual')]) || 0;
    const mUpdated = hasTimestamps ? parseInt(cells[idx('m_updated')], 10) || 0 : 0;
    const cUpdated = hasTimestamps ? parseInt(cells[idx('c_updated')], 10) || 0 : 0;

    let month = localMonths.get(yearMonth);
    if (!month) {
      run('INSERT INTO months (year_month, income, updated) VALUES (?, ?, ?)', [yearMonth, income, mUpdated]);
      const id = lastInsertId();
      month = { id, year_month: yearMonth, income, updated: mUpdated };
      localMonths.set(yearMonth, month);
      ymById.set(id, yearMonth);
      stats.monthsAdded++;
    } else if (mUpdated > (month.updated || 0)) {
      run('UPDATE months SET income = ?, updated = ? WHERE id = ?', [income, mUpdated, month.id]);
      month.income = income;
      month.updated = mUpdated;
      stats.cellsUpdated++;
    }

    const key = yearMonth + '\u0000' + category;
    const cat = localCats.get(key);
    if (!cat) {
      const ord = query(
        'SELECT COALESCE(MAX(sort_order), -1) AS m FROM categories WHERE month_id = ?',
        [month.id]
      )[0].m + 1;
      run(
        'INSERT INTO categories (month_id, uid, name, planned, actual, sort_order, updated) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [month.id, newUid(), category, planned, actual, ord, cUpdated]
      );
      localCats.set(key, { id: lastInsertId(), month_id: month.id, name: category, planned, actual, updated: cUpdated, deleted: 0 });
      stats.categoriesAdded++;
    } else if (cUpdated > (cat.updated || 0)) {
      run('UPDATE categories SET planned = ?, actual = ?, updated = ?, deleted = 0 WHERE id = ?', [planned, actual, cUpdated, cat.id]);
      cat.planned = planned;
      cat.actual = actual;
      cat.updated = cUpdated;
      cat.deleted = 0;
      stats.cellsUpdated++;
    }
  }
  await persist();
  stats.changed = stats.monthsAdded + stats.categoriesAdded + stats.cellsUpdated > 0;
  return stats;
}

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { cur += ch; }
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  out.push(cur);
  return out;
}

window.BudgetDB = {
  DataFormatError,
  SUPPORTED_SCHEMA,
  initDb,
  currentYearMonth,
  hasLocalData,
  getOwner,
  setOwner,
  wipeLocal,
  closeLocal,
  isOpen,
  save: persist,
  listMonths,
  getOrCreateMonth,
  findMonth,
  getMonthData,
  updateIncome,
  updateCategory,
  addCategory,
  deleteCategory,
  renameCategory,
  listDebts,
  findDebt,
  totalOwed,
  addDebt,
  updateDebt,
  deleteDebt,
  exportJson,
  replaceFromJson,
  mergeJson,
  mergeRemoteCsv
};
