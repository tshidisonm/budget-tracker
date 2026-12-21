// gate.js — the lock screens (Offline, Sign in, Set PIN, Enter PIN, Keep or
// discard, Couldn't back up, Error) and clearing the budget from the page.
// Display only: the session controller decides which screen to show.

(function () {
  const $ = (sel) => document.querySelector(sel);
  const SCREENS = [
    'working', 'offline', 'signIn', 'setPin', 'enterPin',
    'keepOrDiscard', 'confirmDiscard', 'backupFailed', 'error'
  ];
  let current = null;
  let lockoutTimer = null;

  function formatDateTime(ms) {
    return new Date(ms).toLocaleString('en-ZA', {
      weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  function clearPinInputs() {
    document.querySelectorAll('.pin-input').forEach((el) => { el.value = ''; });
  }

  function clearErrors() {
    document.querySelectorAll('#gate .gate-error, #changePinError').forEach((el) => { el.textContent = ''; });
  }

  function stopLockout() {
    clearInterval(lockoutTimer);
    lockoutTimer = null;
    $('#enterPinInput').disabled = false;
    $('#enterPinBtn').disabled = false;
  }

  // Removes every trace of budget data from the page, so a locked app has
  // nothing to reveal (not just something covered up).
  function clearBudget() {
    $('#ledgerBody').innerHTML = '';
    $('#monthSelect').innerHTML = '';
    $('#incomeInput').value = '';
    ['#totalPlanned', '#totalActual', '#remaining'].forEach((s) => { $(s).textContent = 'R0'; });
    $('#savingsRate').textContent = '0%';
    $('#debtList').innerHTML = '';
    $('#totalOwed').textContent = 'R0';
    $('#accountEmail').textContent = '';
    hideResetWarning();
    document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  }

  // screen: one of SCREENS. Options:
  //   email        – shown as "Signed in as …" / "Keep it for …"
  //   workingText  – text under the spinner on the working screen
  //   errorText    – body of the error screen
  //   message      – error line on the Sign in screen (popup blocked, etc.)
  //   resetUntil   – Enter PIN: a pending PIN reset can complete at this time
  function show(screen, opts = {}) {
    if (!SCREENS.includes(screen)) throw new Error(`Unknown screen: ${screen}`);
    document.body.classList.add('locked');
    clearBudget();
    $('#gate').classList.remove('hidden');
    if (screen !== current) {
      clearPinInputs();
      clearErrors();
      stopLockout();
    }
    current = screen;

    document.querySelectorAll('#gate .gate-panel').forEach((p) => {
      p.classList.toggle('active', p.dataset.screen === screen);
    });
    if (opts.email !== undefined) {
      document.querySelectorAll('#gate [data-field="email"]').forEach((el) => { el.textContent = opts.email; });
    }
    if (screen === 'working') $('#gateWorkingText').textContent = opts.workingText || 'Loading…';
    if (screen === 'error') $('#gateErrorText').textContent = opts.errorText || 'Something went wrong.';
    if (screen === 'signIn') $('#signInError').textContent = opts.message || '';
    if (screen === 'enterPin') {
      const pending = !!opts.resetUntil;
      $('#pinResetNotice').hidden = !pending;
      $('#pinResetUntil').textContent = pending ? formatDateTime(opts.resetUntil) : '';
    }

    const panel = document.querySelector(`#gate .gate-panel[data-screen="${screen}"]`);
    const focusTarget = panel.querySelector('.pin-input:not(:disabled)') || panel.querySelector('h2');
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  // Unlocks: shows the budget screen. The caller renders the data afterwards.
  function hide() {
    stopLockout();
    clearPinInputs();
    clearErrors();
    current = null;
    $('#gate').classList.add('hidden');
    document.body.classList.remove('locked');
  }

  function setError(id, text) {
    $('#' + id).textContent = text || '';
  }

  // Enter PIN: blocks PIN entry until `untilMs`, with a live countdown, then
  // re-enables it and calls onEnd.
  function setLockout(untilMs, onEnd) {
    stopLockout();
    const input = $('#enterPinInput');
    const button = $('#enterPinBtn');
    const tick = () => {
      const left = untilMs - Date.now();
      if (left <= 0) {
        stopLockout();
        setError('enterPinError', '');
        input.focus({ preventScroll: true });
        if (onEnd) onEnd();
        return;
      }
      const s = Math.ceil(left / 1000);
      setError('enterPinError', `Too many wrong PINs. Try again in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.`);
    };
    input.disabled = true;
    button.disabled = true;
    input.value = '';
    tick();
    lockoutTimer = setInterval(tick, 1000);
  }

  function showResetWarning(requestedAt) {
    $('#resetWarningTime').textContent = formatDateTime(requestedAt);
    $('#resetWarning').hidden = false;
  }

  function hideResetWarning() {
    $('#resetWarning').hidden = true;
  }

  function isLocked() {
    return current !== null;
  }

  $('#dismissResetWarningBtn').addEventListener('click', hideResetWarning);

  window.Gate = {
    show,
    hide,
    isLocked,
    current: () => current,
    clearBudget,
    setError,
    setLockout,
    showResetWarning,
    hideResetWarning,
    formatDateTime
  };
})();
