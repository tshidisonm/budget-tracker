// config.js — deployment settings, committed to the repo.
//
// googleClientId: the OAuth 2.0 Client ID (type "Web application") from
// Google Cloud Console → APIs & Services → Credentials. It looks like
// 1234567890-abc123.apps.googleusercontent.com
//
// A Client ID is public by design — it is sent to every visitor's browser —
// so committing it is safe. Never put a client SECRET here: this app signs in
// entirely in the browser and doesn't use one.
//
// What actually protects the ID is the list of "Authorized JavaScript origins"
// on that credential. Add only:
//   https://<your-username>.github.io   (your GitHub Pages origin)
//   http://localhost:8080               (local development)

window.BudgetConfig = Object.freeze({
  googleClientId: '290597349630-v56apt3u8e0prhoo46hkrvd8q9b4bc91.apps.googleusercontent.com'
});
