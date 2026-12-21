// debts.js — the Debts tab and the add/edit debt form (specs/debts.md).
// Data lives in db.js; app.js owns the Budget/Debts switch and calls render()
// whenever the data may have changed. Every change is saved by db.js and then
// backed up through sync.js.

(function () {
  const $ = (sel) => document.querySelector(sel);
  let editingUid = null; // uid of the debt open in the form; null when adding
  let onChange = () => {};

  function fmtR(n) {
    const v = Number(n) || 0;
    return 'R' + v.toLocaleString('en-ZA', { maximumFractionDigits: 2 });
  }

  function render() {
    if (!window.BudgetDB.isOpen()) return;
    const debts = window.BudgetDB.listDebts();
    $('#totalOwed').textContent = fmtR(window.BudgetDB.totalOwed());
    $('#debtsEmpty').hidden = debts.length > 0;
    const list = $('#debtList');
    list.innerHTML = '';
    debts.forEach((d) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'debt-row' + (d.paidOff ? ' paid-off' : '');
      btn.dataset.uid = d.uid;

      const name = document.createElement('span');
      name.className = 'debt-name';
      name.textContent = d.name;
      const payment = document.createElement('span');
      payment.className = 'debt-payment';
      payment.textContent = fmtR(d.monthly_payment) + ' / month';
      const left = document.createElement('span');
      left.className = 'debt-left';
      left.append(name, payment);

      const balance = document.createElement('strong');
      balance.className = 'debt-balance';
      if (!d.paidOff) balance.textContent = fmtR(d.balance);
      else if (d.balance < 0) balance.textContent = `Paid off (overpaid ${fmtR(-d.balance)})`;
      else balance.textContent = 'Paid off';

      btn.append(left, balance);
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function openForm(uid) {
    const debt = uid ? window.BudgetDB.findDebt(uid) : null;
    if (uid && !debt) return;
    editingUid = debt ? debt.uid : null;
    $('#debtModalTitle').textContent = debt ? 'Edit debt' : 'Add debt';
    $('#debtNameInput').value = debt ? debt.name : '';
    $('#debtBalanceInput').value = debt ? Math.max(debt.balance, 0) : '';
    $('#debtPaymentInput').value = debt ? debt.monthly_payment : '';
    $('#debtError').textContent = '';
    $('#deleteDebtBtn').hidden = !debt;
    $('#deleteDebtConfirm').hidden = true;
    $('#debtModal').classList.remove('hidden');
    $('#debtNameInput').focus();
  }

  function closeForm() {
    editingUid = null;
    $('#debtModal').classList.add('hidden');
  }

  // Reads and checks the form; returns the values or shows an error.
  function readForm() {
    const name = $('#debtNameInput').value.trim();
    const balanceText = $('#debtBalanceInput').value.trim();
    const paymentText = $('#debtPaymentInput').value.trim();
    const balance = Number(balanceText);
    const monthlyPayment = Number(paymentText);
    const error = (msg) => { $('#debtError').textContent = msg; return null; };
    if (!name) return error('Give the debt a name.');
    if (!balanceText || !Number.isFinite(balance)) return error('Enter the current balance.');
    if (editingUid ? balance < 0 : balance <= 0) {
      return error(editingUid ? 'The balance can’t be negative.' : 'The balance must be more than R0.');
    }
    if (!paymentText || !Number.isFinite(monthlyPayment) || monthlyPayment < 0) {
      return error('Enter the monthly payment (R0 or more).');
    }
    return { name, balance, monthlyPayment };
  }

  async function save(e) {
    e.preventDefault();
    const values = readForm();
    if (!values) return;
    if (editingUid) {
      const ok = await window.BudgetDB.updateDebt(editingUid, values);
      if (!ok) window.App.showToast('That debt was deleted on another device.');
    } else {
      await window.BudgetDB.addDebt(values);
    }
    closeForm();
    onChange();
  }

  async function confirmDelete() {
    if (!editingUid) return;
    await window.BudgetDB.deleteDebt(editingUid);
    closeForm();
    onChange();
  }

  // changed: called after any debt change, so the app can refresh the budget
  // and schedule a backup.
  function wire(changed) {
    onChange = changed;
    $('#addDebtBtn').addEventListener('click', () => openForm(null));
    $('#debtList').addEventListener('click', (e) => {
      const row = e.target.closest('.debt-row');
      if (row) openForm(row.dataset.uid);
    });
    $('#debtForm').addEventListener('submit', save);
    $('#cancelDebtBtn').addEventListener('click', closeForm);
    $('#deleteDebtBtn').addEventListener('click', () => {
      const debt = editingUid && window.BudgetDB.findDebt(editingUid);
      $('#deleteDebtName').textContent = debt ? debt.name : 'this debt';
      $('#deleteDebtConfirm').hidden = false;
    });
    $('#keepDebtBtn').addEventListener('click', () => { $('#deleteDebtConfirm').hidden = true; });
    $('#confirmDeleteDebtBtn').addEventListener('click', confirmDelete);
  }

  // Empties the tab (on lock), so no balances stay in the page.
  function clear() {
    closeForm();
    $('#debtList').innerHTML = '';
    $('#totalOwed').textContent = 'R0';
  }

  window.DebtsView = { wire, render, clear };
})();
