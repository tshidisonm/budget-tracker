// app.js — the budget screen: rendering and editing. It runs only after the
// session controller (session.js) has unlocked the app; backups go through
// sync.js after every change.

let state = {
  monthId: null,
  yearMonth: null
};
let wired = false;

const $ = (sel) => document.querySelector(sel);

function fmtR(n) {
  const v = Number(n) || 0;
  return 'R' + v.toLocaleString('en-ZA', { maximumFractionDigits: 0 });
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
  const { month, categories } = window.BudgetDB.getMonthData(monthId);
  state.monthId = month.id;
  state.yearMonth = month.year_month;
  $('#incomeInput').value = month.income;
  renderCategories(categories);
  recalcSummary(month.income, categories);
  window.DebtsView.render();
  await refreshMonthSelector();
}

// Opens a month, creating it (with the default categories) if needed. A new
// month is a change: it is saved and backed up.
async function openMonth(yearMonth) {
  const m = window.BudgetDB.getOrCreateMonth(yearMonth);
  if (m.created) {
    await window.BudgetDB.save();
    window.Sync.schedule();
  }
  await loadMonth(m.id);
}

function renderCategories(categories) {
  const body = $('#ledgerBody');
  body.innerHTML = '';
  categories.forEach((cat) => {
    const tr = document.createElement('tr');
    tr.dataset.id = cat.id;
    // A debt's repayment line: its name follows the debt (specs/debts.md).
    const nameCell = cat.debt
      ? `<div class="name-wrap"><input class="cat-name-input" value="${escapeHtml(cat.name)}" readonly
           title="Rename it on the Debts tab" /><span class="debt-tag">Debt</span></div>`
      : `<input class="cat-name-input" value="${escapeHtml(cat.name)}" />`;
    tr.innerHTML = `
      <td class="col-name">${nameCell}</td>
      <td class="col-amount"><input class="cat-amount-input" type="number" inputmode="decimal" data-field="planned" value="${cat.planned}" /></td>
      <td class="col-amount"><input class="cat-amount-input" type="number" inputmode="decimal" data-field="actual" value="${cat.actual}" /></td>
      <td class="col-action"><button class="row-delete" aria-label="Delete category">✕</button></td>
    `;
    body.appendChild(tr);
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  remainingEl.textContent = fmtR(remaining);
  remainingEl.parentElement.classList.toggle('negative', remaining < 0);
  $('#savingsRate').textContent = (savingsRate * 100).toFixed(1) + '%';
}

function afterDataChange() {
  const { month, categories } = window.BudgetDB.getMonthData(state.monthId);
  recalcSummary(month.income, categories);
  window.DebtsView.render(); // an Actual on a repayment line changes a balance
  window.Sync.schedule();
}

// After a debt is added, edited or deleted: its lines may have changed.
async function afterDebtChange() {
  if (state.monthId !== null) await loadMonth(state.monthId);
  else window.DebtsView.render();
  window.Sync.schedule();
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

// ---------------- Event wiring ----------------

function wireEvents() {
  $('#budgetTab').addEventListener('click', () => setView('budget'));
  $('#debtsTab').addEventListener('click', () => setView('debts'));
  window.DebtsView.wire(afterDebtChange);

  $('#incomeToggle').addEventListener('click', () => {
    const hidden = !document.querySelector('.side').classList.contains('masked');
    setIncomeHidden(hidden);
    if (!hidden) $('#incomeInput').focus();
  });

  $('#incomeInput').addEventListener('change', async (e) => {
    await window.BudgetDB.updateIncome(state.monthId, parseFloat(e.target.value) || 0);
    afterDataChange();
  });

  $('#ledgerBody').addEventListener('change', async (e) => {
    const tr = e.target.closest('tr');
    if (!tr) return;
    const catId = Number(tr.dataset.id);
    if (e.target.classList.contains('cat-amount-input')) {
      const field = e.target.dataset.field;
      await window.BudgetDB.updateCategory(catId, field, parseFloat(e.target.value) || 0);
      afterDataChange();
    } else if (e.target.classList.contains('cat-name-input') && !e.target.readOnly) {
      await window.BudgetDB.renameCategory(catId, e.target.value.trim() || 'Untitled');
      afterDataChange();
    }
  });

  $('#ledgerBody').addEventListener('click', async (e) => {
    if (e.target.classList.contains('row-delete')) {
      const tr = e.target.closest('tr');
      const catId = Number(tr.dataset.id);
      await window.BudgetDB.deleteCategory(catId);
      tr.remove();
      afterDataChange();
    }
  });

  $('#addCategoryBtn').addEventListener('click', async () => {
    await window.BudgetDB.addCategory(state.monthId, 'New category');
    const { categories } = window.BudgetDB.getMonthData(state.monthId);
    renderCategories(categories);
    afterDataChange();
  });

  $('#monthSelect').addEventListener('change', (e) => loadMonth(Number(e.target.value)));

  $('#prevMonth').addEventListener('click', () => openMonth(shiftYearMonth(state.yearMonth, -1)));
  $('#nextMonth').addEventListener('click', () => openMonth(shiftYearMonth(state.yearMonth, 1)));
  $('#newMonthBtn').addEventListener('click', () => openMonth(shiftYearMonth(state.yearMonth, 1)));

  $('#settingsBtn').addEventListener('click', () => {
    const last = window.DriveBackup.lastSync();
    $('#lastSyncNote').textContent = last ? 'Last backed up: ' + new Date(last).toLocaleString('en-ZA') : 'Not backed up yet.';
    $('#settingsModal').classList.remove('hidden');
  });
  $('#closeSettingsBtn').addEventListener('click', () => $('#settingsModal').classList.add('hidden'));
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

// True while the user is typing in one of the budget's fields.
function isEditing() {
  const el = document.activeElement;
  return !!el && el.tagName === 'INPUT' && $('#app').contains(el);
}

// Re-renders after data changed underneath the screen (a merge from Drive).
// Keeps the month on screen if it still exists; local ids survive merges.
// While the user is typing, waits until they leave the field, so a merge
// never replaces what they're in the middle of entering.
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
document.addEventListener('focusout', () => {
  // focusout fires before focus moves on; check once it has.
  setTimeout(() => {
    if (pendingRerender && !isEditing()) rerender();
  }, 0);
});

function reset() {
  state = { monthId: null, yearMonth: null };
  pendingRerender = false;
  setIncomeHidden(true);
  window.DebtsView.clear();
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

window.App = { start, rerender, reset, showToast };
