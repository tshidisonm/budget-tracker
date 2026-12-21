// items.js — the item edit sheet and the group sheet
// (specs/budget-screen-refactor.md, "Edit sheet" and "Groups"). Data lives in
// db.js; app.js opens these sheets and re-renders the month when they report
// a change.

(function () {
  const $ = (sel) => document.querySelector(sel);
  const NEW_GROUP = '__new__';

  let hooks = { changed: async () => {}, monthId: () => null, findItem: () => null, closed: () => {} };
  let editingItem = null; // id of the item in the sheet; null when adding
  let editingGroup = null; // uid of the group in the group sheet

  const fmtR = (n) => window.App.fmtR(n);

  function monthName() {
    return $('#monthSelect').selectedOptions[0]?.textContent || 'this month';
  }

  // ---- Item sheet ---------------------------------------------------------

  function fillGroupSelect(selected) {
    const select = $('#itemGroupSelect');
    select.innerHTML = '';
    const add = (value, label) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    };
    window.BudgetDB.listGroups().forEach((g) => add(g.uid, g.name));
    add('', 'Other');
    add(NEW_GROUP, '+ New group…');
    select.value = selected && [...select.options].some((o) => o.value === selected) ? selected : '';
    showNewGroupField();
  }

  function showNewGroupField() {
    const isNew = $('#itemGroupSelect').value === NEW_GROUP;
    $('#newGroupField').hidden = !isNew;
    if (isNew) {
      $('#newGroupInput').value = '';
      $('#newGroupInput').focus();
    }
  }

  // id: an item of the month on screen, or null to add one.
  function openItem(id) {
    const item = id === null ? null : hooks.findItem(id);
    if (id !== null && !item) return;
    editingItem = item ? item.id : null;
    $('#itemModalTitle').textContent = item ? 'Edit item' : 'Add item';
    $('#itemNameInput').value = item ? item.name : '';
    $('#itemNameInput').readOnly = !!(item && item.debt);
    $('#itemNameNote').hidden = !(item && item.debt);
    $('#itemPlannedInput').value = item ? item.planned : '';
    $('#itemActualInput').value = item ? item.actual : '';
    fillGroupSelect(item ? item.grp : '');
    $('#itemError').textContent = '';
    $('#deleteItemBtn').hidden = !item;
    $('#deleteItemConfirm').hidden = true;
    $('#itemModal').classList.remove('hidden');
    (item && item.debt ? $('#itemPlannedInput') : $('#itemNameInput')).focus();
  }

  function closeItem() {
    editingItem = null;
    $('#itemModal').classList.add('hidden');
    hooks.closed();
  }

  function amount(sel, label) {
    const text = $(sel).value.trim();
    if (text === '') return 0;
    const v = Number(text);
    if (!Number.isFinite(v) || v < 0) throw new Error(`${label} must be R0 or more.`);
    return v;
  }

  async function saveItem(e) {
    e.preventDefault();
    const error = (msg) => { $('#itemError').textContent = msg; };
    const name = $('#itemNameInput').value.trim();
    if (!name) return error('Give the item a name.');
    let planned;
    let actual;
    try {
      planned = amount('#itemPlannedInput', 'Planned');
      actual = amount('#itemActualInput', 'Actual');
    } catch (err) {
      return error(err.message);
    }
    let groupUid = $('#itemGroupSelect').value || null;
    if (groupUid === NEW_GROUP) {
      const groupName = $('#newGroupInput').value.trim();
      if (!groupName) return error('Give the new group a name.');
      groupUid = await window.BudgetDB.addGroup(groupName);
    }
    const values = { name, planned, actual, groupUid };
    if (editingItem === null) {
      const monthId = hooks.monthId();
      if (monthId === null) return closeItem();
      await window.BudgetDB.addItem(monthId, values);
    } else if (hooks.findItem(editingItem)) {
      await window.BudgetDB.updateItem(editingItem, values);
    } else {
      window.App.showToast('That item was deleted on another device.');
    }
    closeItem();
    await hooks.changed();
  }

  async function deleteItem() {
    if (editingItem === null) return;
    await window.BudgetDB.deleteCategory(editingItem);
    closeItem();
    await hooks.changed();
  }

  // ---- Group sheet ----------------------------------------------------------

  function openGroup(uid) {
    const groups = window.BudgetDB.listGroups();
    const i = groups.findIndex((g) => g.uid === uid);
    if (i < 0) return;
    editingGroup = uid;
    $('#groupNameInput').value = groups[i].name;
    $('#groupError').textContent = '';
    $('#moveGroupUpBtn').disabled = i === 0;
    $('#moveGroupDownBtn').disabled = i === groups.length - 1;
    $('#deleteGroupConfirm').hidden = true;
    $('#groupModal').classList.remove('hidden');
    $('#groupNameInput').focus();
  }

  function closeGroup() {
    editingGroup = null;
    $('#groupModal').classList.add('hidden');
    hooks.closed();
  }

  async function saveGroup(e) {
    e.preventDefault();
    const name = $('#groupNameInput').value.trim();
    if (!name) {
      $('#groupError').textContent = 'Give the group a name.';
      return;
    }
    if (editingGroup) await window.BudgetDB.renameGroup(editingGroup, name);
    closeGroup();
    await hooks.changed();
  }

  async function moveGroup(delta) {
    if (!editingGroup) return;
    const uid = editingGroup;
    await window.BudgetDB.moveGroup(uid, delta);
    await hooks.changed();
    openGroup(uid); // refresh which moves are possible
  }

  async function deleteGroup() {
    if (!editingGroup) return;
    await window.BudgetDB.deleteGroup(editingGroup);
    closeGroup();
    await hooks.changed();
  }

  // ---- Wiring -------------------------------------------------------------

  // h: { changed, monthId, findItem, closed } from app.js.
  function wire(h) {
    hooks = h;
    $('#itemForm').addEventListener('submit', saveItem);
    $('#cancelItemBtn').addEventListener('click', closeItem);
    $('#itemGroupSelect').addEventListener('change', showNewGroupField);
    $('#deleteItemBtn').addEventListener('click', () => {
      const item = editingItem !== null && hooks.findItem(editingItem);
      $('#deleteItemText').textContent = `Delete ${item ? item.name : 'this item'} from ${monthName()}?`;
      $('#deleteItemConfirm').hidden = false;
    });
    $('#keepItemBtn').addEventListener('click', () => { $('#deleteItemConfirm').hidden = true; });
    $('#confirmDeleteItemBtn').addEventListener('click', deleteItem);

    $('#groupForm').addEventListener('submit', saveGroup);
    $('#cancelGroupBtn').addEventListener('click', closeGroup);
    $('#moveGroupUpBtn').addEventListener('click', () => moveGroup(-1));
    $('#moveGroupDownBtn').addEventListener('click', () => moveGroup(1));
    $('#deleteGroupBtn').addEventListener('click', () => {
      const g = window.BudgetDB.listGroups().find((x) => x.uid === editingGroup);
      $('#deleteGroupText').textContent =
        `Delete the ${g ? g.name : ''} group? Its items move to Other, in every month.`;
      $('#deleteGroupConfirm').hidden = false;
    });
    $('#keepGroupBtn').addEventListener('click', () => { $('#deleteGroupConfirm').hidden = true; });
    $('#confirmDeleteGroupBtn').addEventListener('click', deleteGroup);
  }

  // Closes both sheets (on lock).
  function clear() {
    editingItem = null;
    editingGroup = null;
    $('#itemModal').classList.add('hidden');
    $('#groupModal').classList.add('hidden');
  }

  window.ItemSheets = { wire, openItem, openGroup, clear, fmtR };
})();
