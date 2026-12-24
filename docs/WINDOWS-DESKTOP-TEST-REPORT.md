# OpenBiz Manager — Windows Desktop Release Test Report

**Date:** 24 December 2026  
**Repository:** ahmedsarwar8307-cpu/OpenBiz-Manager  
**Release branch:** main  
**Merged PR:** #5 — Add secure Windows desktop app (Electron) and release verification  
**Merge commit:** 34d4b3a86a611f5393a56b8170422c459e9d3ffe

## Executive result

**PASS — Windows x64 installer built, silently installed, and launched successfully.** The packaged Electron smoke test exercised first-run setup, the isolated preload bridge, Demo-mode transition, the localhost API health endpoint, and the packaged React UI.

## Automated test results

| Check | Linux CI | Windows CI | Result |
|---|---:|---:|---|
| Clean dependency install | Pass | Pass | Pass |
| TypeScript + ESLint | Pass | Pass | Pass |
| Vitest | 133 passed / 15 files | 133 passed / 15 files | Pass |
| Production Vite build | Pass | Pass | Pass |
| Playwright Chromium E2E | 7 passed | 7 passed | Pass |
| Electron server bundle | — | Pass | Pass |
| Windows x64 NSIS installer | — | Pass | Pass |
| Silent installation | — | Pass | Pass |
| Installed-app smoke test | — | Pass | Pass |

**Automated test count:** 140 test cases passed (133 Vitest + 7 Playwright), on both CI platforms. The additional packaged-app smoke test also passed.

## Packaged desktop smoke-test coverage

- Windows NSIS installer completed a silent install successfully.
- The installed OpenBiz Manager executable launched in smoke-test mode.
- First-run setup HTML opened and its setup-only preload bridge was available.
- Selecting Demo mode saved configuration and transitioned into the main application without exiting the app.
- The main renderer received the read-only configuration bridge, but not the setup IPC bridge.
- Renderer checks confirmed Node.js `require` and `process` were not exposed.
- Express bound to `127.0.0.1` only, using an ephemeral port.
- `/api/health` returned the expected healthy Demo-mode response.
- The packaged React entry page loaded and reported the OpenBiz Manager title.

## Issues found and fixes applied

1. **Node 24/npm 11 lockfile incompatibility:** CI initially rejected the existing lockfile. The application/test runtime was returned to Node 22, matching the project's previously successful pipeline; GitHub Actions themselves were upgraded to current action versions.
2. **Windows optional native dependency:** Windows npm installation skipped the Rolldown native binding. The Windows workflow now explicitly installs `@rolldown/binding-win32-x64-msvc@1.5.1` without changing the project lockfile.
3. **CommonJS linting:** The TypeScript `no-require-imports` rule conflicted with Electron's required CommonJS entrypoints. The exception is scoped only to `desktop/**/*.cjs`; the rest of the project retains its lint rules.
4. **First-run window transition:** The main window is now opened before closing the setup window, preventing the app from quitting during first-run setup.
5. **Preload permissions:** Setup IPC is isolated in `setup-preload.cjs`; the main app gets only the read-only configuration bridge.
6. **Navigation guard:** Main-window navigation now compares exact URL origins instead of using a string-prefix check; setup navigation is restricted to its exact local HTML file.
7. **Credential safety:** Setup rejects `sb_secret_` keys and legacy JWTs with the `service_role` claim. Only a public publishable/anon key is accepted.

## Warnings and known limitations

- Vite reports a non-blocking bundle chunk-size warning.
- The PWA development server reports warnings during browser tests; the E2E suite still passes.
- Existing transitive dependencies emit Node deprecation warnings for `punycode` and legacy `url.parse()` usage. These did not fail the build or tests and were not silently suppressed.
- The installer is unsigned because no code-signing certificate was configured. Windows may show an unknown-publisher / SmartScreen warning.
- Live Supabase sign-in and real business transactions were not automated: doing so would require user credentials and would risk writing to production business data. Configure the desktop app with the existing Project URL and public anon/publishable key, then verify sign-in and a safe read-only workflow on the user's PC.
- No Supabase migrations, schema changes, production writes, resets, or data deletion were performed.
- No public hosting or public release was created.

## Installer artifact

- **Artifact:** `openbiz-manager-windows-x64`
- **Installer:** `OpenBiz Manager Setup 1.0.0.exe`
- **Artifact size:** 153,611,306 bytes (approximately 146.5 MiB)
- **Retention:** 14 days from the workflow run
- **Download:** https://github.com/ahmedsarwar8307-cpu/OpenBiz-Manager/actions/runs/51546007576/artifacts/17752245780

## CI run links

- [Linux CI — passed](https://github.com/ahmedsarwar8307-cpu/OpenBiz-Manager/actions/runs/51546007751)
- [Windows desktop verification — passed](https://github.com/ahmedsarwar8307-cpu/OpenBiz-Manager/actions/runs/51546007576)
- [Merged pull request #5](https://github.com/ahmedsarwar8307-cpu/OpenBiz-Manager/pull/5)

## Release conclusion

The Windows x64 desktop installer has passed the automated Linux and Windows release gates, including actual silent installation and a launch test of the packaged application. It is ready for the user's first-run connection to the existing Supabase project and manual Live sign-in verification. This report does not claim that real production business workflows have been validated.
