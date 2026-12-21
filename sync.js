// sync.js — backs the local database up to budget_data.json in the signed-in
// user's Google Drive. Every backup first downloads the Drive copy and merges
// it in (spec "Merge rules"), so two devices on one account don't overwrite
// each other's newer changes; then it uploads the merged result.
//
// - One backup runs at a time; a change made during a backup queues one more.
// - Temporary Drive errors (rate limits, 5xx) are retried after 2 s, 4 s, …
//   up to 60 s, with "Backup failed — retrying" in the status line.
// - Anything else (offline, Google session gone, an unreadable or newer Drive
//   file) stops backups and is handed to the session controller, which locks.
//   Nothing is ever uploaded over a Drive file that couldn't be read.

(function () {
  const DATA_FILE = 'budget_data.json';
  const DEBOUNCE_MS = 1500;
  const RETRY_FIRST_MS = 2000;
  const RETRY_MAX_MS = 60000;

  let running = null;
  let again = false;
  let timer = null;
  let retryTimer = null;
  let retryDelay = 0;
  let enabled = false;
  let flushing = false;
  let onFatal = (err) => console.error(err);

  const $ = (sel) => document.querySelector(sel);

  function timeLabel(d = new Date()) {
    return d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
  }

  function setStatus(kind, text) {
    $('#backupDot').className = 'dot ' + (kind === 'error' ? 'dot-error' : kind === 'off' ? 'dot-off' : 'dot-on');
    $('#backupStatusText').textContent = text;
  }

  function clearTimers() {
    clearTimeout(timer);
    clearTimeout(retryTimer);
    timer = null;
    retryTimer = null;
  }

  function isRetryable(err) {
    return err instanceof window.DriveBackup.DriveError && err.kind === 'drive';
  }

  async function backupOnce() {
    if (!retryDelay) setStatus('syncing', 'Backing up…');
    const remote = await window.DriveBackup.readJsonFile(DATA_FILE);
    let changed = false;
    if (remote) changed = (await window.BudgetDB.mergeJson(remote)).changed;
    await window.DriveBackup.writeJsonFile(DATA_FILE, window.BudgetDB.exportJson());
    retryDelay = 0;
    setStatus('on', 'Backed up ' + timeLabel());
    return changed;
  }

  // Downloads, merges and uploads now. Resolves when Drive has the result;
  // rejects with the DriveError / DataFormatError that stopped it.
  function syncNow() {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let changed = false;
      do {
        again = false;
        if (await backupOnce()) changed = true;
      } while (again);
      if (changed && enabled) await window.App.rerender();
    })().finally(() => {
      running = null;
    });
    return running;
  }

  function handleError(err) {
    if (!enabled || flushing) return; // locked meanwhile, or sign-out is handling it
    if (isRetryable(err)) {
      console.warn('Backup failed, retrying', err);
      retryDelay = retryDelay ? Math.min(retryDelay * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
      setStatus('error', 'Backup failed — retrying');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(run, retryDelay);
      return;
    }
    disable();
    onFatal(err);
  }

  function run() {
    timer = null;
    retryTimer = null;
    syncNow().catch(handleError);
  }

  // Backs up shortly after a change. A pending retry is replaced: the change
  // is backed up after the usual short wait, and a failure continues the
  // back-off where it left off.
  function schedule() {
    if (!enabled) return;
    clearTimers();
    timer = setTimeout(run, DEBOUNCE_MS);
  }

  // Backs up right now, waiting for any backup already running, including
  // changes made while it ran. Resolves only once Drive has everything;
  // rejects if that isn't possible (offline, Drive failing). Sign-out wipes
  // the device only after this resolves.
  async function flush() {
    clearTimers();
    flushing = true;
    try {
      if (running) await running.catch(() => {});
      await syncNow();
    } finally {
      flushing = false;
    }
  }

  // Reads the account's Drive copy: the document, or null if there is none.
  function readRemote() {
    return window.DriveBackup.readJsonFile(DATA_FILE);
  }

  // The session controller turns backups on when it unlocks and off when it locks.
  function enable() {
    enabled = true;
  }

  function disable() {
    enabled = false;
    retryDelay = 0;
    clearTimers();
    setStatus('off', 'Not backed up yet');
  }

  // Called with errors that must lock the app.
  function setFatalHandler(fn) {
    onFatal = fn;
  }

  window.Sync = { DATA_FILE, syncNow, schedule, flush, readRemote, enable, disable, setFatalHandler };
})();
