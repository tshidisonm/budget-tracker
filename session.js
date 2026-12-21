// session.js — the session controller. Decides which lock screen is shown and
// when the budget may appear: Google sign-in (account chooser) → PIN → sort
// out the data on this device → budget. See specs/google-signin-drive-json.md,
// "Launch flow".
//
// Each sign-in attempt is a "flow". Locking (offline, errors, too many wrong
// PINs) starts a new one, and every await checks it is still current, so an
// abandoned flow can never unlock the app.

(function () {
  const $ = (sel) => document.querySelector(sel);
  const LEGACY_CSV_FILE = 'budget_backup.csv';
  const IDLE_MS = 15 * 60 * 1000;
  const IDLE_CHECK_MS = 30 * 1000;
  const ACTIVITY_WRITE_MS = 5 * 1000;
  const LS_LAST_ACTIVITY = 'budget_last_activity'; // shared by every open tab
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('budget-ledger-session') : null;

  let flow = 0;
  let account = null; // { id, email } of the Google account in this flow
  let pinRecord = null; // its budget_pin.json, or null when it has no PIN
  let cancelledResetAt = null; // a PIN reset cancelled by this sign-in, for the warning
  let unlocked = false;

  const isStale = (id) => id !== flow;

  // ---- Locking ------------------------------------------------------------

  // Abandons any sign-in in progress, forgets the Google session and shows a
  // lock screen. Local data stays saved on the device (only sign-out wipes
  // it), but this tab drops its in-memory copy.
  function lockTo(screen, opts = {}) {
    flow++;
    unlocked = false;
    account = null;
    pinRecord = null;
    cancelledResetAt = null;
    window.Sync.disable();
    window.App.reset();
    window.DriveBackup.clearSession();
    window.BudgetDB.closeLocal();
    $('#changePinBtn').hidden = true;
    $('#signOutBtn').hidden = true;
    window.Gate.show(screen, opts);
  }

  // ---- Sign-out -------------------------------------------------------------

  // Manual (Sign out button) or after 15 minutes without activity. Backs up,
  // and wipes the device only once Drive has confirmed everything. If the
  // backup can't complete, the data is kept and the app locks.
  async function signOut(reason) {
    if (!unlocked) return;
    const id = ++flow;
    unlocked = false;
    window.Sync.disable(); // no more scheduled backups; flush() does the last one
    window.Gate.show('working', {
      workingText: reason === 'idle'
        ? 'Signing out after 15 minutes without activity…'
        : 'Backing up and signing out…'
    });
    try {
      await window.Sync.flush();
    } catch (err) {
      console.error(err);
      if (isStale(id)) return;
      lockTo('backupFailed');
      return;
    }
    if (isStale(id)) return;
    try {
      await window.BudgetDB.wipeLocal();
    } catch (err) {
      console.error(err);
      if (!isStale(id)) lockTo('error', { errorText: 'Your data is backed up, but it couldn’t be removed from this device. Try signing in and out again.' });
      return;
    }
    if (isStale(id)) return;
    if (channel) channel.postMessage({ type: 'signedOut' });
    lockTo('signIn', {
      message: reason === 'idle' ? 'You were signed out after 15 minutes without activity.' : ''
    });
  }

  // ---- Inactivity -------------------------------------------------------------

  let lastActivityWrite = 0;

  function markActivity(force) {
    const now = Date.now();
    if (!force && now - lastActivityWrite < ACTIVITY_WRITE_MS) return;
    lastActivityWrite = now;
    localStorage.setItem(LS_LAST_ACTIVITY, String(now));
  }

  // Runs on a timer and whenever the app becomes visible or focused again,
  // since mobile browsers pause timers in the background.
  function checkIdle() {
    if (!unlocked) return;
    const last = Number(localStorage.getItem(LS_LAST_ACTIVITY)) || 0;
    if (Date.now() - last >= IDLE_MS) signOut('idle');
  }

  function timeLabel(ms) {
    return new Date(ms).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
  }

  // Turns an error from Google, Drive or the data files into a lock screen.
  function fail(err) {
    console.error(err);
    const { DriveError } = window.DriveBackup;
    const { DataFormatError } = window.BudgetDB;
    const { PinError } = window.Pin;

    if (err instanceof DriveError) {
      if (err.kind === 'offline') return lockTo('offline');
      if (err.kind === 'popup') {
        return lockTo('signIn', {
          message: 'The Google sign-in window was closed or blocked. Allow pop-ups for this site, then try again.'
        });
      }
      if (err.kind === 'auth') {
        let message = 'Google sign-in didn’t complete. Please try again.';
        if (/not granted/.test(err.message)) {
          message = 'This app needs access to its own files in your Google Drive. Sign in again and allow it.';
        } else if (/expired/.test(err.message)) {
          message = 'Your Google session expired. Sign in again to continue.';
        }
        return lockTo('signIn', { message });
      }
      if (err.kind === 'corrupt') {
        return lockTo('error', {
          errorText: /budget_pin/.test(err.message)
            ? 'Your PIN file in Google Drive (budget_pin.json) couldn’t be read. To set a new PIN, delete that file from your Google Drive, then try again.'
            : 'Your budget file in Google Drive (budget_data.json) couldn’t be read, so it hasn’t been changed.'
        });
      }
      return lockTo('error', {
        errorText: 'Google Drive didn’t respond properly. Nothing has been changed. Try again in a moment.'
      });
    }
    if (err instanceof DataFormatError) {
      return lockTo('error', {
        errorText: err.kind === 'schemaTooNew'
          ? 'This budget was saved by a newer version of the app. Reload the app to update it, then try again.'
          : 'Your budget file in Google Drive (budget_data.json) couldn’t be read, so it hasn’t been changed.'
      });
    }
    if (err instanceof PinError) {
      return lockTo('error', {
        errorText: err.kind === 'schemaTooNew'
          ? 'Your PIN was set by a newer version of the app. Reload the app to update it, then try again.'
          : 'Your PIN file in Google Drive (budget_pin.json) couldn’t be read. To set a new PIN, delete that file from your Google Drive, then try again.'
      });
    }
    return lockTo('error', { errorText: 'Something went wrong. Nothing has been changed.' });
  }

  // Runs one step of a flow; errors become lock screens unless the flow was
  // abandoned meanwhile.
  async function step(id, fn) {
    try {
      await fn();
    } catch (err) {
      if (!isStale(id)) fail(err);
    }
  }

  // ---- Google sign-in -----------------------------------------------------

  function onSignIn() {
    const id = ++flow;
    window.Gate.show('working', { workingText: 'Waiting for Google…' });
    step(id, async () => {
      // Called straight from the click, so the browser allows Google's popup.
      account = await window.DriveBackup.signIn();
      if (isStale(id)) return;
      window.Gate.show('working', { workingText: 'Checking your PIN…' });
      pinRecord = await window.Pin.load();
      if (isStale(id)) return;
      await showPinScreen(id);
    });
  }

  // ---- PIN ------------------------------------------------------------------

  async function showPinScreen(id) {
    const email = account.email;
    if (!pinRecord || window.Pin.resetState(pinRecord).state === 'ready') {
      window.Gate.show('setPin', { email });
      return;
    }
    const reset = window.Pin.resetState(pinRecord);
    window.Gate.show('enterPin', { email, resetUntil: reset.state === 'pending' ? reset.until : null });
    const until = await window.Pin.lockedUntil();
    if (isStale(id)) return;
    if (until) window.Gate.setLockout(until);
  }

  function onSetPin(e) {
    e.preventDefault();
    const id = flow;
    const pin = $('#setPinInput').value;
    if (!window.Pin.isValidPin(pin)) return window.Gate.setError('setPinError', 'Use exactly 6 digits.');
    if (pin !== $('#setPinConfirm').value) return window.Gate.setError('setPinError', 'The PINs don’t match.');
    window.Gate.show('working', { workingText: 'Saving your PIN…' });
    step(id, async () => {
      pinRecord = await window.Pin.set(pin, pinRecord);
      if (isStale(id)) return;
      await openBudget(id);
    });
  }

  function onEnterPin(e) {
    e.preventDefault();
    const id = flow;
    const pin = $('#enterPinInput').value;
    const button = $('#enterPinBtn');
    button.disabled = true;
    step(id, async () => {
      const result = await window.Pin.check(pin, pinRecord);
      if (isStale(id)) return;
      button.disabled = false;
      if (result.ok) {
        cancelledResetAt = result.cancelledResetAt;
        await openBudget(id);
        return;
      }
      if (result.lockedUntil) {
        lockTo('signIn', {
          message: `Too many wrong PINs. You can try again at ${timeLabel(result.lockedUntil)}.`
        });
        return;
      }
      $('#enterPinInput').value = '';
      $('#enterPinInput').focus();
      const left = result.attemptsLeft;
      window.Gate.setError('enterPinError', `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
    });
  }

  // Forgot PIN: confirm with Google again (same account only), then start the
  // 12-hour wait. The budget stays locked.
  function onForgotPin() {
    const id = ++flow;
    const expected = account;
    window.Gate.show('working', { workingText: 'Confirm it’s you with Google…' });
    step(id, async () => {
      const again = await window.DriveBackup.signIn({ loginHint: expected.email });
      if (isStale(id)) return;
      if (again.id !== expected.id) {
        lockTo('signIn', {
          message: 'That was a different Google account, so no PIN reset was started. Sign in again.'
        });
        return;
      }
      account = again;
      const current = await window.Pin.load();
      if (isStale(id)) return;
      pinRecord = current ? await window.Pin.requestReset(current) : null;
      if (isStale(id)) return;
      await showPinScreen(id);
    });
  }

  // ---- The data on this device ---------------------------------------------

  async function openBudget(id) {
    window.Gate.show('working', { workingText: 'Opening your budget…' });
    const hasData = await window.BudgetDB.hasLocalData();
    const owner = hasData ? await window.BudgetDB.getOwner() : null;
    if (isStale(id)) return;

    if (hasData && !owner) {
      // Saved before sign-in existed: upgrade it (adds category ids) and ask.
      await window.BudgetDB.initDb({ seedIfEmpty: false });
      if (isStale(id)) return;
      window.Gate.show('keepOrDiscard', { email: account.email });
      return;
    }
    if (hasData && owner.id === account.id) {
      await window.BudgetDB.initDb({ seedIfEmpty: false });
    } else {
      // Nothing here, or another account's data: never shown, wiped first.
      if (hasData) await window.BudgetDB.wipeLocal();
      if (isStale(id)) return;
      await loadFromDrive(id);
    }
    if (isStale(id)) return;
    // Merge with Drive and upload, in case the last change didn't get there.
    await window.Sync.syncNow();
    await unlock(id);
  }

  async function loadFromDrive(id) {
    const doc = await window.Sync.readRemote();
    if (isStale(id)) return;
    await window.BudgetDB.setOwner(account);
    if (doc) await window.BudgetDB.replaceFromJson(doc);
    else await window.BudgetDB.initDb({ seedIfEmpty: true }); // new account: default categories
  }

  function onKeep() {
    const id = flow;
    window.Gate.show('working', { workingText: 'Combining your data…' });
    step(id, async () => {
      const doc = await window.Sync.readRemote();
      if (isStale(id)) return;
      if (doc) {
        await window.BudgetDB.mergeJson(doc, { adoptByName: true });
      } else {
        const csv = await window.DriveBackup.readTextFile(LEGACY_CSV_FILE);
        if (isStale(id)) return;
        if (csv) await window.BudgetDB.mergeRemoteCsv(csv);
      }
      await window.DriveBackup.writeJsonFile(window.Sync.DATA_FILE, window.BudgetDB.exportJson());
      if (isStale(id)) return;
      // Claimed only once Drive has it, so an interrupted Keep asks again.
      await window.BudgetDB.setOwner(account);
      await unlock(id);
    });
  }

  function onConfirmDiscard() {
    const id = flow;
    window.Gate.show('working', { workingText: 'Deleting the data on this device…' });
    step(id, async () => {
      await window.BudgetDB.wipeLocal();
      if (isStale(id)) return;
      await loadFromDrive(id);
      if (isStale(id)) return;
      await window.Sync.syncNow();
      await unlock(id);
    });
  }

  // ---- Unlocked -------------------------------------------------------------

  async function unlock(id) {
    if (isStale(id)) return;
    unlocked = true;
    markActivity(true);
    window.Gate.hide();
    $('#accountEmail').textContent = account.email;
    $('#changePinBtn').hidden = false;
    $('#signOutBtn').hidden = false;
    window.Sync.enable();
    await window.App.start();
    if (cancelledResetAt) window.Gate.showResetWarning(cancelledResetAt);
  }

  // ---- Change PIN (while unlocked) ------------------------------------------

  function openChangePin() {
    document.querySelectorAll('#changePinModal .pin-input').forEach((el) => { el.value = ''; });
    window.Gate.setError('changePinError', '');
    $('#settingsModal').classList.add('hidden');
    $('#changePinModal').classList.remove('hidden');
    $('#currentPinInput').focus();
  }

  function closeChangePin() {
    $('#changePinModal').classList.add('hidden');
  }

  function onChangePin(e) {
    e.preventDefault();
    const id = flow;
    const current = $('#currentPinInput').value;
    const next = $('#newPinInput').value;
    if (!window.Pin.isValidPin(next)) return window.Gate.setError('changePinError', 'The new PIN must be exactly 6 digits.');
    if (next !== $('#newPinConfirm').value) return window.Gate.setError('changePinError', 'The new PINs don’t match.');
    step(id, async () => {
      const result = await window.Pin.change(current, next, pinRecord);
      if (isStale(id)) return;
      if (result.ok) {
        pinRecord = await window.Pin.load();
        closeChangePin();
        window.App.showToast('PIN changed');
        if (result.cancelledResetAt) window.Gate.showResetWarning(result.cancelledResetAt);
        return;
      }
      if (result.lockedUntil) {
        lockTo('signIn', {
          message: `Too many wrong PINs. You can try again at ${timeLabel(result.lockedUntil)}.`
        });
        return;
      }
      $('#currentPinInput').value = '';
      const left = result.attemptsLeft;
      window.Gate.setError('changePinError', `Wrong current PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
    });
  }

  // ---- Start ------------------------------------------------------------------

  function wire() {
    $('#gateSignInBtn').addEventListener('click', onSignIn);
    $('#setPinForm').addEventListener('submit', onSetPin);
    $('#enterPinForm').addEventListener('submit', onEnterPin);
    $('#forgotPinBtn').addEventListener('click', onForgotPin);
    $('#keepDataBtn').addEventListener('click', onKeep);
    $('#discardDataBtn').addEventListener('click', () => window.Gate.show('confirmDiscard'));
    $('#cancelDiscardBtn').addEventListener('click', () => window.Gate.show('keepOrDiscard', { email: account.email }));
    $('#confirmDiscardBtn').addEventListener('click', onConfirmDiscard);
    $('#backupFailedSignInBtn').addEventListener('click', () => lockTo(navigator.onLine ? 'signIn' : 'offline'));
    $('#signOutBtn').addEventListener('click', () => signOut('manual'));

    // Inactivity: any tap, key, scroll or edit counts, in any open tab.
    ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart'].forEach((type) => {
      document.addEventListener(type, () => { if (unlocked) markActivity(false); }, { capture: true, passive: true });
    });
    document.addEventListener('scroll', () => { if (unlocked) markActivity(false); }, { capture: true, passive: true });
    setInterval(checkIdle, IDLE_CHECK_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIdle(); });
    window.addEventListener('focus', checkIdle);
    window.addEventListener('pageshow', checkIdle);

    // Signing out in one tab locks every other open tab, which also drops its
    // in-memory copy so it can't show or save the wiped data.
    if (channel) {
      channel.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'signedOut' && (unlocked || window.BudgetDB.isOpen())) {
          lockTo('signIn', { message: 'You signed out in another tab.' });
        }
      });
    }
    $('#gateErrorRetryBtn').addEventListener('click', () => location.reload());
    $('#changePinBtn').addEventListener('click', openChangePin);
    $('#cancelChangePinBtn').addEventListener('click', closeChangePin);
    $('#changePinForm').addEventListener('submit', onChangePin);

    // Offline means locked, whether signing in or using the budget.
    window.addEventListener('offline', () => lockTo('offline'));
    window.addEventListener('online', () => {
      if (window.Gate.current() === 'offline') lockTo('signIn');
    });
  }

  function start() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW registration failed', e));
    }
    wire();
    // Backup errors that can't be retried (offline, Google session gone,
    // unreadable Drive file) lock the app; local data is kept.
    window.Sync.setFatalHandler(fail);
    if (!navigator.onLine) return lockTo('offline');
    if (!window.DriveBackup.isConfigured()) {
      return lockTo('error', {
        errorText: 'Google sign-in isn’t set up yet: the Google Client ID is missing from config.js.'
      });
    }
    lockTo('signIn');
  }

  window.Session = { isUnlocked: () => unlocked };

  start();
})();
