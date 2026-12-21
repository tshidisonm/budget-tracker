// drive.js — Google sign-in and Google Drive file storage.
// Uses Google Identity Services (GIS) for OAuth and the Drive v3 REST API
// directly via fetch — no server, so this works from a static GitHub Pages
// site. Scope is drive.file: the app can only see/write files IT created,
// never the rest of the user's Drive.
//
// The Client ID comes from config.js. No client secret is used.

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const GIS_WAIT_MS = 8000;

const LS_LAST_SYNC = 'budget_drive_last_sync';
const LS_FILE_IDS_PREFIX = 'budget_file_ids:'; // + account id → { fileName: fileId }

// kind: 'offline' – no connection / Google unreachable (lock the app)
//       'auth'    – token missing, expired, revoked or Drive not granted (sign in again)
//       'popup'   – sign-in popup blocked or closed (stay on Sign in, "Try again")
//       'corrupt' – a Drive file exists but can't be parsed (lock, never overwrite)
//       'drive'   – any other Drive error, e.g. rate limit or 5xx (retry)
class DriveError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.name = 'DriveError';
    this.kind = kind;
    this.status = status;
  }
}

let tokenClient = null;
let accessToken = null;
let tokenExpiry = 0;
let account = null; // { id, email, name } of the signed-in Google account

// ---- Configuration ----------------------------------------------------

function getClientId() {
  return (window.BudgetConfig && window.BudgetConfig.googleClientId) || '';
}

function isConfigured() {
  return !!getClientId();
}

// ---- Tokens -------------------------------------------------------------

function isConnected() {
  return !!accessToken && Date.now() < tokenExpiry;
}

function lastSync() {
  return localStorage.getItem(LS_LAST_SYNC) || null;
}

// The GIS script loads async from accounts.google.com and isn't cached by the
// service worker, so it can be missing (offline) or still loading.
function waitForGis() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    (function check() {
      if (window.google && google.accounts && google.accounts.oauth2) return resolve();
      if (Date.now() - started > GIS_WAIT_MS) {
        return reject(new DriveError('offline', 'Google sign-in could not be loaded.'));
      }
      setTimeout(check, 100);
    })();
  });
}

async function ensureTokenClient() {
  if (!isConfigured()) {
    throw new DriveError('auth', 'No Google Client ID set in config.js.');
  }
  await waitForGis();
  if (!tokenClient) {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: getClientId(),
      scope: SCOPE,
      callback: () => {}, // replaced per request below
      error_callback: () => {}
    });
  }
  return tokenClient;
}

// prompt: 'select_account' – always show Google's account chooser (sign-in)
//         'none'           – never show UI; fails if the user must interact
async function requestToken({ prompt, loginHint }) {
  const client = await ensureTokenClient();
  return new Promise((resolve, reject) => {
    client.callback = (resp) => {
      if (resp.error) {
        reject(new DriveError('auth', `Google sign-in failed: ${resp.error}`));
        return;
      }
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) {
        reject(new DriveError('auth', 'Google Drive access was not granted.'));
        return;
      }
      accessToken = resp.access_token;
      tokenExpiry = Date.now() + (Number(resp.expires_in) - 60) * 1000;
      resolve(accessToken);
    };
    client.error_callback = (err) => {
      reject(new DriveError('popup', `Google sign-in window ${err && err.type ? err.type : 'failed'}.`));
    };
    const overrides = { prompt };
    if (loginHint) overrides.login_hint = loginHint;
    client.requestAccessToken(overrides);
  });
}

// Interactive sign-in. Always shows the account chooser, even when the
// browser is already signed in to Google. Resolves with the account.
async function signIn({ loginHint } = {}) {
  clearSession();
  await requestToken({ prompt: 'select_account', loginHint });
  return getAccount();
}

// Mid-session token refresh without any UI (tokens last about an hour).
// Rejects with kind 'auth' and a "session expired" message when the user has
// to sign in again — including when the browser blocks Google's window, as
// it usually does for a refresh that wasn't started by a click.
async function refreshSilently() {
  try {
    await requestToken({ prompt: 'none', loginHint: account ? account.email : undefined });
  } catch (err) {
    if (err instanceof DriveError && err.kind === 'offline') throw err;
    accessToken = null;
    tokenExpiry = 0;
    throw new DriveError('auth', 'Your Google session expired.');
  }
  return accessToken;
}

async function ensureFreshToken() {
  if (isConnected()) return accessToken;
  if (!accessToken && !account) {
    throw new DriveError('auth', 'Not signed in.');
  }
  return refreshSilently();
}

// Forgets the token and account in this tab. Doesn't revoke the app's
// access, so the next sign-in doesn't have to ask for consent again.
function clearSession() {
  accessToken = null;
  tokenExpiry = 0;
  account = null;
}

// ---- Requests -----------------------------------------------------------

async function errorFromResponse(res) {
  let reason = '';
  let message = '';
  try {
    const body = await res.json();
    reason = body.error && body.error.errors && body.error.errors[0] ? body.error.errors[0].reason : '';
    message = body.error && body.error.message ? body.error.message : '';
  } catch {
    // non-JSON error body
  }
  const detail = `Drive request failed: ${res.status} ${message || reason}`.trim();
  if (res.status === 401) {
    accessToken = null;
    tokenExpiry = 0;
    return new DriveError('auth', 'Your Google session expired.', res.status);
  }
  if (res.status === 403 && !/rateLimit/i.test(reason)) {
    return new DriveError('auth', detail, res.status);
  }
  return new DriveError('drive', detail, res.status);
}

// Authorised fetch. Returns the Response for ok and 404 (callers handle
// "not found"); throws DriveError for everything else.
async function driveFetch(url, options = {}) {
  const token = await ensureFreshToken();
  let res;
  try {
    res = await fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` }
    });
  } catch {
    throw new DriveError('offline', 'Could not reach Google Drive.');
  }
  if (res.ok || res.status === 404) return res;
  throw await errorFromResponse(res);
}

// ---- Account ------------------------------------------------------------

// The signed-in Google account. permissionId is Drive's stable id for the
// user; drive.file allows reading it, so no extra scope is needed.
async function getAccount() {
  if (account) return account;
  const res = await driveFetch(`${DRIVE_API}/about?fields=user(permissionId,emailAddress,displayName)`);
  if (!res.ok) throw new DriveError('drive', 'Could not read the Google account.', res.status);
  const { user } = await res.json();
  account = { id: user.permissionId, email: user.emailAddress, name: user.displayName || '' };
  return account;
}

// ---- Files --------------------------------------------------------------

function fileIdCache() {
  const key = LS_FILE_IDS_PREFIX + account.id;
  let ids = {};
  try {
    ids = JSON.parse(localStorage.getItem(key)) || {};
  } catch {
    ids = {};
  }
  return {
    get: (name) => ids[name] || null,
    set: (name, id) => {
      ids[name] = id;
      localStorage.setItem(key, JSON.stringify(ids));
    },
    drop: (name) => {
      delete ids[name];
      localStorage.setItem(key, JSON.stringify(ids));
    }
  };
}

async function findFileId(name) {
  await getAccount();
  const cache = fileIdCache();
  const cached = cache.get(name);
  if (cached) return cached;
  const q = encodeURIComponent(`name = '${name.replace(/['\\]/g, '\\$&')}' and trashed = false`);
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${q}&orderBy=modifiedTime desc&pageSize=1&fields=files(id)&spaces=drive`
  );
  const data = await res.json();
  if (data.files && data.files.length) {
    cache.set(name, data.files[0].id);
    return data.files[0].id;
  }
  return null;
}

// Returns the file's text, or null when the app has no file by that name.
async function readTextFile(name) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const fileId = await findFileId(name);
    if (!fileId) return null;
    const res = await driveFetch(`${DRIVE_API}/files/${fileId}?alt=media`);
    if (res.status === 404) {
      // Deleted in Drive since we cached its id — search again once.
      fileIdCache().drop(name);
      continue;
    }
    return res.text();
  }
  return null;
}

// Returns the parsed file, or null when it doesn't exist. Throws kind
// 'corrupt' when it exists but isn't valid JSON, so callers never overwrite it.
async function readJsonFile(name) {
  const text = await readTextFile(name);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new DriveError('corrupt', `${name} in Google Drive could not be read.`);
  }
}

// Creates or replaces a file by name. Recreates it if it was deleted in Drive.
async function writeFile(name, content, mimeType) {
  const boundary = '-------budgetledgerboundary';
  const body =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify({ name, mimeType }) + '\r\n' +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n` +
    content + '\r\n' +
    `--${boundary}--`;
  const headers = { 'Content-Type': `multipart/related; boundary=${boundary}` };

  let fileId = await findFileId(name);
  if (fileId) {
    const res = await driveFetch(`${UPLOAD_API}/files/${fileId}?uploadType=multipart&fields=id`, {
      method: 'PATCH',
      headers,
      body
    });
    if (res.ok) {
      localStorage.setItem(LS_LAST_SYNC, new Date().toISOString());
      return res.json();
    }
    fileIdCache().drop(name); // 404: deleted in Drive, create it again below
  }
  const res = await driveFetch(`${UPLOAD_API}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers,
    body
  });
  if (!res.ok) throw new DriveError('drive', `Could not create ${name} in Google Drive.`, res.status);
  const json = await res.json();
  fileIdCache().set(name, json.id);
  localStorage.setItem(LS_LAST_SYNC, new Date().toISOString());
  return json;
}

async function writeJsonFile(name, obj) {
  return writeFile(name, JSON.stringify(obj), 'application/json');
}

window.DriveBackup = {
  DriveError,
  isConfigured,
  isConnected,
  lastSync,
  signIn,
  refreshSilently,
  clearSession,
  getAccount,
  readTextFile,
  readJsonFile,
  writeFile,
  writeJsonFile
};
