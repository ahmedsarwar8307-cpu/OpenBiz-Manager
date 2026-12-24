# OpenBiz Manager — Windows Desktop App

## What the desktop app does

The Windows app wraps the existing React + Express application in Electron. It runs the Express API on a random localhost-only port (127.0.0.1) and opens the existing web UI in a secured desktop window. It does not expose the local API to your network.

The desktop installer does not create, reset, migrate, or delete any Supabase tables or business records. Live mode connects to the same Supabase project and uses the signed-in user's Supabase session and existing Row Level Security policies. Demo mode remains separate from Live data.

## First launch

1. Install OpenBiz Manager Setup on Windows 10/11 x64.
2. On first launch, enter your Supabase Project URL and publishable/anon public key. These are the same two public client values used as VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your existing local .env file.
3. Do not enter a Supabase service-role key or database password.
4. Choose Save connection & open app. Sign in with your existing OpenBiz account.
5. If you want to explore first, choose Use Demo mode. Live connection can be configured later from OpenBiz → Configure Supabase connection…

The URL and public key are stored in the current Windows user's OpenBiz application-data folder. They are not committed to GitHub or sent to a third-party service by the desktop shell. Supabase's public anon/publishable key is not an administrative credential; authorization continues to depend on the signed-in user's JWT and database RLS.

## Data and upgrades

- Live business records remain in the existing Supabase project.
- Demo workspace data is held in the Electron app's local browser storage.
- Reinstalling or upgrading the app does not delete the app-data folder.
- Uninstalling the app is configured not to delete its app-data folder.
- The installer does not include a database migration runner. Apply future database migrations through the existing reviewed Supabase migration workflow.
- Create and verify a current OpenBiz backup before major upgrades, as with any business system.

## Build locally

Requirements: Node.js 22.18+ and npm 10+.

    npm ci
    npm run desktop:package

The Windows x64 NSIS installer is written to release/. No Node.js installation is required on the target PC.

## Security boundaries

- Electron renderer: contextIsolation enabled, nodeIntegration disabled, sandbox enabled.
- The Express server binds only to IPv4 loopback on an ephemeral port.
- External HTTPS links are opened in the default browser.
- Only the Supabase public client key is supported by the setup screen. No service-role key is read or used.
- The app is not code-signed yet. Windows SmartScreen may display an unknown-publisher warning for the installer.
