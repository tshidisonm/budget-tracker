// app.js — the budget screen: rendering, Paid, month navigation and the
// Budget / Debts switch. It runs only after the session controller
// (session.js) has unlocked the app; backups go through sync.js after every
// change. The item and group sheets live in items.js, the Debts tab in
// debts.js. Layout and behaviour: specs/budget-screen-refactor.md.

let state = {
  monthId: null,
  yearMonth: null
};
let wired = false;

const $ = (sel) => document.querySelector(sel);

const LONG_PRESS_MS = 500;

function fmtR(n) {
  const v = Number(n) || 0;
  const s = Math.abs(v).toLocaleString('en-ZA', { maximumFractionDigits: 2 });
  return (v < 0 ? '−R' : 'R') + s;
}

function showToast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), 2600);
}

async function refreshMonthSelector() {
  const months = window.BudgetDB.listMonths();
  const select = $('#monthSelect');
  select.innerHTML = '';
  months.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = monthLabel(m.year_month);
    select.appendChild(opt);
  });
  select.value = state.monthId;
}

function monthLabel(yearMonth) {
  const [y, m] = yearMonth.split('-').map(Number);
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });
}

function shiftYearMonth(yearMonth, delta) {
  const [y, m] = yearMonth.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function loadMonth(monthId) {
  const { month, categories, notes } = window.BudgetDB.getMonthData(monthId);
  state.monthId = month.id;
  state.yearMonth = month.year_month;
  $('#incomeInput').value = month.income;
  renderItems(categories, notes);
  recalcSummary(month.income, categories);
  window.DebtsView.render();
  await refreshMonthSelector();
}

// Opens a month, creating it (a copy of the previous month) if needed. A new
// month is a change: it is saved and backed up.
async function openMonth(yearMonth) {
  const m = window.BudgetDB.getOrCreateMonth(yearMonth);
  if (m.created) {
    await window.BudgetDB.save();
    window.Sync.schedule();
  }
  await loadMonth(m.id);
}

// ---------------- The list ----------------

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

// The amount shown on a row: Planned, or "R1 200 of R2 000" once something
// has been paid towards an unpaid item.
function rowAmount(c) {
  const actual = Number(c.actual) || 0;
  if (!c.paid && actual > 0) return `${fmtR(actual)} of ${fmtR(c.planned)}`;
  return fmtR(c.planned);
}

function renderRow(c) {
  const li = el('li', 'item' + (c.paid ? ' paid' : ''));
  li.dataset.id = c.id;

  const main = el('button', 'item-main');
  main.type = 'button';
  main.setAttribute('aria-label', `${c.name}, ${rowAmount(c)}${c.paid ? ', paid' : ''}. Edit`);
  const nameWrap = el('span', 'item-name-wrap');
  nameWrap.appendChild(el('span', 'item-name', c.name));
  if (c.debt) nameWrap.appendChild(el('span', 'debt-tag', 'Debt'));
  main.append(nameWrap, el('span', 'item-amount', rowAmount(c)));

  const check = el('button', 'paid-btn');
  check.type = 'button';
  check.setAttribute('aria-pressed', String(c.paid));
  check.setAttribute('aria-label', c.paid ? `${c.name} is paid. Mark as not paid` : `Mark ${c.name} as paid`);
  check.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>';

  li.append(main, check);
  return li;
}

// Collapsed groups (specs/budget-screen-refactor.md, "Collapsing groups"):
// remembered on this device only, as group uids ('' for Other). db.js
// wipeLocal() forgets them on sign-out.
const LS_COLLAPSED = 'budget-ledger-collapsed';

function collapsedGroups() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_COLLAPSED));
    return new Set(Array.isArray(v) ? v : []);
  } catch (e) {
    return new Set();
  }
}

function toggleCollapsed(key) {
  const set = collapsedGroups();
  if (set.has(key)) set.delete(key);
  else set.add(key);
  localStorage.setItem(LS_COLLAPSED, JSON.stringify([...set]));
  if (state.monthId !== null) loadMonth(state.monthId);
}

const CHEVRON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>';
const PENCIL_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z M13.5 6.5l4 4" /></svg>';

// Groups in their order, then Other. The Other heading is shown only when
// there are other groups, so a budget without groups is a plain list. Each
// heading shows its comment for the month (specs/group-comments.md) beneath it.
// Tapping a heading collapses or expands the group; its ✎ opens the group sheet.
function renderItems(categories, notes = {}) {
  const body = $('#ledgerBody');
  body.innerHTML = '';
  const groups = window.BudgetDB.listGroups();
  const sections = groups.map((g) => ({ uid: g.uid, name: g.name, items: [] }));
  const byUid = new Map(sections.map((s) => [s.uid, s]));
  const other = { uid: null, name: 'Other', items: [] };
  categories.forEach((c) => (byUid.get(c.grp) || other).items.push(c));
  if (other.items.length || !sections.length) sections.push(other);

  const collapsed = collapsedGroups();
  sections.forEach((sec) => {
    const wrap = el('section', 'group');
    const key = sec.uid || '';
    if (sections.length > 1 || sec.uid) {
      const isCollapsed = collapsed.has(key);
      const subtotal = sec.items.reduce((s, c) => s + Number(c.planned), 0);
      const paid = sec.items.filter((c) => c.paid).length;
      const head = el('div', 'group-head');
      head.dataset.group = key;
      const toggle = el('button', 'group-toggle');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(!isCollapsed));
      toggle.insertAdjacentHTML('beforeend', CHEVRON_SVG);
      toggle.appendChild(el('span', 'group-name', sec.name));
      if (isCollapsed && sec.items.length) {
        toggle.appendChild(el('span', 'group-paid', `${paid} of ${sec.items.length} paid`));
      }
      toggle.appendChild(el('span', 'group-total', fmtR(subtotal)));
      const edit = el('button', 'group-edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', sec.uid ? `Edit the ${sec.name} group` : 'Edit the comment for Other');
      edit.innerHTML = PENCIL_SVG;
      head.append(toggle, edit);
      wrap.appendChild(head);
      if (isCollapsed) {
        wrap.classList.add('collapsed');
        body.appendChild(wrap);
        return;
      }
      const note = notes[key];
      if (note) wrap.appendChild(el('p', 'group-note', note));
    }
    const ul = el('ul', 'items');
    sec.items.forEach((c) => ul.appendChild(renderRow(c)));
    if (!sec.items.length) ul.appendChild(el('li', 'group-empty', 'No items in this group this month.'));
    wrap.appendChild(ul);
    body.appendChild(wrap);
  });
}

function recalcSummary(income, categories) {
  const totalPlanned = categories.reduce((s, c) => s + Number(c.planned), 0);
  const totalActual = categories.reduce((s, c) => s + Number(c.actual), 0);
  const remaining = income - totalPlanned;
  const savingsCategory = categories.find((c) => /saving|invest|tfsa/i.test(c.name));
  const savingsRate = income > 0 && savingsCategory ? (Number(savingsCategory.planned) / income) : 0;

  $('#totalPlanned').textContent = fmtR(totalPlanned);
  $('#totalActual').textContent = fmtR(totalActual);
  const remainingEl = $('#remaining');
  const noIncome = !(Number(income) > 0);
  remainingEl.textContent = noIncome ? 'Add your income' : fmtR(remaining);
  remainingEl.classList.toggle('prompt', noIncome);
  remainingEl.parentElement.classList.toggle('negative', !noIncome && remaining < 0);
  $('#savingsRate').textContent = (savingsRate * 100).toFixed(1) + '%';
}

function findItem(id) {
  if (state.monthId === null) return null;
  return window.BudgetDB.getMonthData(state.monthId).categories.find((c) => c.id === id) || null;
}

// Re-renders the month after a change and schedules a backup.
async function afterDataChange() {
  if (state.monthId !== null) await loadMonth(state.monthId);
  else window.DebtsView.render();
  window.Sync.schedule();
}

// ---------------- Paid ----------------

async function markPaid(id) {
  await window.BudgetDB.markPaid(id);
  await afterDataChange();
}

let unpaidTarget = null;

// "Mark Rent as not paid?" — from a long-press on a paid row or a tap on its
// filled check.
function askUnpaid(id) {
  const c = findItem(id);
  if (!c || !c.paid) return;
  unpaidTarget = id;
  $('#unpaidTitle').textContent = `Mark ${c.name} as not paid?`;
  const before = c.actual_before_paid === null ? 0 : c.actual_before_paid;
  $('#unpaidText').textContent = `Its Actual amount goes back to ${fmtR(before)}.`;
  $('#unpaidModal').classList.remove('hidden');
  $('#keepPaidBtn').focus();
}

function closeUnpaid() {
  unpaidTarget = null;
  $('#unpaidModal').classList.add('hidden');
  runPendingRerender();
}

// Long-press on a paid row. A press that moves (scrolling) or ends early is
// an ordinary tap; a completed long-press swallows the click that follows.
let press = null;
let swallowClick = false;

function startPress(e) {
  const li = e.target.closest('.item.paid');
  if (!li || e.button > 0) return;
  swallowClick = false;
  press = {
    x: e.clientX,
    y: e.clientY,
    timer: setTimeout(() => {
      press = null;
      swallowClick = true;
      if (navigator.vibrate) navigator.vibrate(10);
      askUnpaid(Number(li.dataset.id));
    }, LONG_PRESS_MS)
  };
}

function cancelPress(e) {
  if (!press) return;
  if (e && e.type === 'pointermove' && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10) return;
  clearTimeout(press.timer);
  press = null;
}

// ---------------- Event wiring ----------------

function wireEvents() {
  $('#budgetTab').addEventListener('click', () => setView('budget'));
  $('#debtsTab').addEventListener('click', () => setView('debts'));
  window.DebtsView.wire(afterDataChange);
  window.ItemSheets.wire({
    changed: afterDataChange,
    monthId: () => state.monthId,
    findItem,
    closed: runPendingRerender
  });

  $('#incomeToggle').addEventListener('click', () => {
    const hidden = !document.querySelector('.side').classList.contains('masked');
    setIncomeHidden(hidden);
    if (!hidden) $('#incomeInput').focus();
  });

  $('#incomeInput').addEventListener('change', async (e) => {
    await window.BudgetDB.updateIncome(state.monthId, parseFloat(e.target.value) || 0);
    const { month, categories } = window.BudgetDB.getMonthData(state.monthId);
    recalcSummary(month.income, categories);
    window.Sync.schedule();
  });

  const list = $('#ledgerBody');
  list.addEventListener('click', (e) => {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    const head = e.target.closest('.group-head');
    if (head) {
      if (e.target.closest('.group-edit')) window.ItemSheets.openGroup(head.dataset.group);
      else if (e.target.closest('.group-toggle')) toggleCollapsed(head.dataset.group);
      return;
    }
    const li = e.target.closest('.item');
    if (!li) return;
    const id = Number(li.dataset.id);
    if (e.target.closest('.paid-btn')) {
      if (li.classList.contains('paid')) askUnpaid(id);
      else markPaid(id);
    } else if (e.target.closest('.item-main')) {
      window.ItemSheets.openItem(id);
    }
  });
  list.addEventListener('pointerdown', startPress);
  list.addEventListener('pointermove', cancelPress);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => list.addEventListener(t, cancelPress));
  // No context menu on a long-press (text selection is off in the CSS).
  list.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.item')) e.preventDefault();
  });

  $('#markUnpaidBtn').addEventListener('click', async () => {
    const id = unpaidTarget;
    closeUnpaid();
    if (id !== null) {
      await window.BudgetDB.markUnpaid(id);
      await afterDataChange();
    }
  });
  $('#keepPaidBtn').addEventListener('click', closeUnpaid);

  $('#addCategoryBtn').addEventListener('click', () => window.ItemSheets.openItem(null));

  $('#monthSelect').addEventListener('change', (e) => loadMonth(Number(e.target.value)));
  $('#prevMonth').addEventListener('click', () => openMonth(shiftYearMonth(state.yearMonth, -1)));
  $('#nextMonth').addEventListener('click', () => openMonth(shiftYearMonth(state.yearMonth, 1)));

  $('#settingsBtn').addEventListener('click', () => {
    const last = window.DriveBackup.lastSync();
    $('#lastSyncNote').textContent = last ? 'Last backed up: ' + new Date(last).toLocaleString('en-ZA') : 'Not backed up yet.';
    $('#settingsModal').classList.remove('hidden');
  });
  $('#closeSettingsBtn').addEventListener('click', () => $('#settingsModal').classList.add('hidden'));
}

// 'budget' or 'debts'.
function setView(view) {
  const debts = view === 'debts';
  $('#budgetView').hidden = debts;
  $('#debtsView').hidden = !debts;
  $('#budgetTab').classList.toggle('active', !debts);
  $('#debtsTab').classList.toggle('active', debts);
  $('#budgetTab').setAttribute('aria-selected', String(!debts));
  $('#debtsTab').setAttribute('aria-selected', String(debts));
  if (debts) window.DebtsView.render();
}

// ---------------- Called by the session controller ----------------

// Shows the budget, opening the current month (created if needed).
async function start() {
  if (!wired) {
    wireEvents();
    wired = true;
  }
  await openMonth(window.BudgetDB.currentYearMonth());
}

// True while the user is typing in the budget or has a sheet open.
function isEditing() {
  const a = document.activeElement;
  if (a && a.tagName === 'INPUT' && $('#app').contains(a)) return true;
  return !!document.querySelector('.modal:not(.hidden)');
}

// Re-renders after data changed underneath the screen (a merge from Drive).
// Keeps the month on screen if it still exists; local ids survive merges.
// While the user is typing or has a sheet open, waits until they finish, so a
// merge never replaces what they're in the middle of entering.
async function rerender() {
  if (window.Gate.isLocked() || !window.BudgetDB.isOpen() || state.yearMonth === null) return;
  if (isEditing()) {
    pendingRerender = true;
    return;
  }
  pendingRerender = false;
  const m = window.BudgetDB.findMonth(state.yearMonth);
  if (m) await loadMonth(m.id);
  else await start();
}

let pendingRerender = false;
function runPendingRerender() {
  // Runs once focus has settled (focusout fires before focus moves on).
  setTimeout(() => {
    if (pendingRerender && !isEditing()) rerender();
  }, 0);
}
document.addEventListener('focusout', runPendingRerender);

function reset() {
  state = { monthId: null, yearMonth: null };
  pendingRerender = false;
  unpaidTarget = null;
  cancelPress();
  setIncomeHidden(true);
  window.DebtsView.clear();
  window.ItemSheets.clear();
  setView('budget');
}

// Take-home income and Remaining (which would give income away) start hidden;
// the Show button reveals them until the app locks or reloads.
function setIncomeHidden(hidden) {
  const side = document.querySelector('.side');
  const btn = $('#incomeToggle');
  if (!side || !btn) return;
  side.classList.toggle('masked', hidden);
  btn.textContent = hidden ? 'Show' : 'Hide';
  btn.setAttribute('aria-pressed', String(!hidden));
}

window.App = { start, rerender, reset, showToast, fmtR };
