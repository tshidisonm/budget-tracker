// pin.js — the app PIN: a second step after Google sign-in, because a browser
// already signed in to Google needs only one click on the account chooser.
//
// The PIN is never stored. budget_pin.json in the user's Google Drive holds a
// salted PBKDF2-SHA-256 hash, so the same PIN works on every device. Wrong
// attempts are counted on this device; 5 in a row block PIN entry for
// 5 minutes. "Forgot PIN" records a reset request in the same file; a new PIN
// can be set only 12 hours later, and entering the correct PIN before then
// cancels it. See specs/google-signin-drive-json.md, "App PIN".

(function () {
  const PIN_FILE = 'budget_pin.json';
  const PIN_LENGTH = 6;
  const SCHEMA = 1;
  const ITERATIONS = 210000;
  const MIN_ITERATIONS = 100000;
  const MAX_ITERATIONS = 5000000;
  const SALT_BYTES = 16;
  const HASH_BITS = 256;
  const MAX_ATTEMPTS = 5;
  const LOCKOUT_MS = 5 * 60 * 1000;
  const RESET_WAIT_MS = 12 * 60 * 60 * 1000;
  const LS_ATTEMPTS_PREFIX = 'budget_pin_attempts:'; // + account id

  // kind: 'schemaTooNew' – written by a newer version of the app
  //       'invalid'      – not a PIN file this app understands
  //       'notAllowed'   – setting a PIN without the current one, while a PIN
  //                        exists and no reset has completed its wait
  class PinError extends Error {
    constructor(kind, message) {
      super(message);
      this.name = 'PinError';
      this.kind = kind;
    }
  }

  function isValidPin(pin) {
    return typeof pin === 'string' && new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin);
  }

  function toBase64(bytes) {
    return btoa(String.fromCharCode(...bytes));
  }

  function fromBase64(text) {
    const s = atob(text);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  async function derive(pin, salt, iterations) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      key,
      HASH_BITS
    );
    return new Uint8Array(bits);
  }

  // Compares every byte, so the time taken doesn't reveal how much matched.
  function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  }

  async function makeRecord(pin) {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    const hash = await derive(pin, salt, ITERATIONS);
    return {
      schemaVersion: SCHEMA,
      algo: 'PBKDF2-SHA-256',
      iterations: ITERATIONS,
      salt: toBase64(salt),
      hash: toBase64(hash)
    };
  }

  function validateRecord(record) {
    if (!record || typeof record !== 'object' || typeof record.schemaVersion !== 'number') {
      throw new PinError('invalid', 'The PIN file in Google Drive could not be read.');
    }
    if (record.schemaVersion > SCHEMA) {
      throw new PinError('schemaTooNew', 'The PIN was set by a newer version of the app.');
    }
    const ok =
      record.algo === 'PBKDF2-SHA-256' &&
      Number.isInteger(record.iterations) &&
      record.iterations >= MIN_ITERATIONS &&
      record.iterations <= MAX_ITERATIONS &&
      typeof record.salt === 'string' &&
      typeof record.hash === 'string' &&
      (record.resetRequestedAt === undefined || Number.isFinite(record.resetRequestedAt));
    if (!ok) throw new PinError('invalid', 'The PIN file in Google Drive could not be read.');
    try {
      if (fromBase64(record.salt).length < SALT_BYTES || fromBase64(record.hash).length !== HASH_BITS / 8) throw 0;
    } catch {
      throw new PinError('invalid', 'The PIN file in Google Drive could not be read.');
    }
  }

  async function verify(pin, record) {
    const actual = await derive(pin, fromBase64(record.salt), record.iterations);
    return sameBytes(actual, fromBase64(record.hash));
  }

  // ---- Drive file ---------------------------------------------------------

  // The signed-in account's PIN record, or null when it has no PIN yet (or
  // deleted budget_pin.json to reset it). Throws PinError for a file it can't
  // use; the caller must not overwrite it.
  async function load() {
    const record = await window.DriveBackup.readJsonFile(PIN_FILE);
    if (record === null) return null;
    validateRecord(record);
    return record;
  }

  async function save(record) {
    await window.DriveBackup.writeJsonFile(PIN_FILE, record);
    return record;
  }

  // ---- Wrong-attempt lockout (this device) --------------------------------

  async function attemptsKey() {
    const account = await window.DriveBackup.getAccount();
    return LS_ATTEMPTS_PREFIX + account.id;
  }

  function readAttempts(key) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      if (v && Number.isFinite(v.count) && Number.isFinite(v.lockedUntil)) return v;
    } catch {
      // fall through
    }
    return { count: 0, lockedUntil: 0 };
  }

  // When PIN entry is blocked on this device for the signed-in account, the
  // time it unblocks; otherwise 0.
  async function lockedUntil() {
    const { lockedUntil: until } = readAttempts(await attemptsKey());
    return until > Date.now() ? until : 0;
  }

  async function recordFailure() {
    const key = await attemptsKey();
    const a = readAttempts(key);
    a.count += 1;
    if (a.count >= MAX_ATTEMPTS) {
      a.count = 0;
      a.lockedUntil = Date.now() + LOCKOUT_MS;
    }
    localStorage.setItem(key, JSON.stringify(a));
    return { attemptsLeft: a.lockedUntil > Date.now() ? 0 : MAX_ATTEMPTS - a.count, lockedUntil: a.lockedUntil > Date.now() ? a.lockedUntil : 0 };
  }

  async function clearFailures() {
    localStorage.removeItem(await attemptsKey());
  }

  // ---- PIN reset ----------------------------------------------------------

  // { state: 'none' } | { state: 'pending', requestedAt, until } | { state: 'ready', requestedAt }
  function resetState(record, now = Date.now()) {
    if (!record || !record.resetRequestedAt) return { state: 'none' };
    const until = record.resetRequestedAt + RESET_WAIT_MS;
    return now >= until
      ? { state: 'ready', requestedAt: record.resetRequestedAt }
      : { state: 'pending', requestedAt: record.resetRequestedAt, until };
  }

  // "Forgot PIN", after the user has signed in to Google again with the same
  // account. Starts the 12-hour wait; asking again doesn't restart it.
  async function requestReset(record) {
    if (!record) throw new PinError('invalid', 'There is no PIN to reset.');
    if (record.resetRequestedAt) return record;
    return save({ ...record, resetRequestedAt: Date.now() });
  }

  // ---- Checking and setting -----------------------------------------------

  // Checks a PIN typed on the Enter PIN screen. Results:
  //   { ok: true, cancelledResetAt }  – correct; cancelledResetAt is the time a
  //                                      pending reset was requested (now
  //                                      cancelled), or null
  //   { ok: false, attemptsLeft, lockedUntil } – wrong, or blocked
  async function check(pin, record) {
    const blockedUntil = await lockedUntil();
    if (blockedUntil) return { ok: false, attemptsLeft: 0, lockedUntil: blockedUntil };
    if (!isValidPin(pin) || !(await verify(pin, record))) {
      return { ok: false, ...(await recordFailure()) };
    }
    await clearFailures();
    let cancelledResetAt = null;
    if (record.resetRequestedAt) {
      cancelledResetAt = record.resetRequestedAt;
      const { resetRequestedAt, ...rest } = record;
      await save(rest);
    }
    return { ok: true, cancelledResetAt };
  }

  // Sets a PIN without knowing the current one. Allowed only when the account
  // has no PIN, or a Forgot PIN reset has finished its 12-hour wait.
  async function set(pin, record) {
    if (!isValidPin(pin)) throw new PinError('invalid', `The PIN must be ${PIN_LENGTH} digits.`);
    if (record && resetState(record).state !== 'ready') {
      throw new PinError('notAllowed', 'A PIN is already set for this account.');
    }
    const saved = await save(await makeRecord(pin));
    await clearFailures();
    return saved;
  }

  // Change PIN while signed in. The current PIN counts towards the
  // wrong-attempt lockout, so this can't be used to guess it.
  async function change(currentPin, newPin, record) {
    if (!isValidPin(newPin)) throw new PinError('invalid', `The new PIN must be ${PIN_LENGTH} digits.`);
    const result = await check(currentPin, record);
    if (!result.ok) return result;
    await save(await makeRecord(newPin));
    return { ok: true, cancelledResetAt: result.cancelledResetAt };
  }

  window.Pin = {
    PinError,
    PIN_LENGTH,
    MAX_ATTEMPTS,
    LOCKOUT_MS,
    RESET_WAIT_MS,
    isValidPin,
    load,
    lockedUntil,
    resetState,
    requestReset,
    check,
    set,
    change
  };
})();
