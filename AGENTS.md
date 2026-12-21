# Project guidance

- This is a static, vanilla JavaScript PWA. There is no package manager, build step, or test suite.
- Keep the app serverless; preserve the existing SQLite/IndexedDB persistence behavior.
- Offline: the app shell must still load offline (service worker), but by design the budget stays locked until an online Google sign-in + PIN. This is an approved exception to "offline-capable"; see `specs/google-signin-drive-json.md` ("Key decisions").
- Sign-in, PIN, backup and locking rules are specified in `specs/google-signin-drive-json.md`; update the spec before changing that behavior.
- When changing any app file, bump `CACHE_NAME` in `sw.js` and keep its `SHELL_FILES` in step with the scripts `index.html` loads.
- Serve locally with `python3 -m http.server 8080` and open `http://localhost:8080`.
- Do not add dependencies or generated files unless the task requires them.
