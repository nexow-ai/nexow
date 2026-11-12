# Privacy policy

**Last updated:** 12 November 2026

Nexow is a cloud workspace for building dashboards, widgets, automations, and market-data connections. Using Nexow requires an account: by default your workspace is stored in your account's cloud storage so it is available — live — on every device you sign in from. An opt-in **privacy mode** keeps everything on your own device instead.

This policy explains what Nexow stores, where, and the choices you have.

## The short version

- **Cloud by default.** Dashboards, widgets, layout, runtime state, settings, agents, and connection settings are stored in your account's cloud storage (Supabase) and synced in realtime across your devices.
- **Privacy mode is yours to switch on.** In Account → Security you can move your entire workspace out of the cloud and onto your device. Nexow's cloud then holds none of your workspace data, and your data stops following you across devices.
- **Credentials are always encrypted.** In cloud mode, venue API keys and BYOK AI keys are stored encrypted at rest (AES-GCM; the key lives in server configuration, never in the database). In privacy mode they are encrypted on your device under a non-extractable browser key and never uploaded.
- **Logout cleans the device.** In cloud mode, signing out removes your workspace data from the browser; it stays safe in your account. In privacy mode, signing out keeps your data on the device (it is the only copy).
- **No ad tracking.** Nexow does not use third-party advertising cookies or sell personal data.
- **Anonymous performance data, with a switch.** After you accept the cookie notice, Nexow sends one anonymous sample per session about how fast the app loaded, and an anonymous report when the app hits an error it did not handle (see below). Neither carries your account, address or content; neither is sent in privacy mode; and one switch in Settings → General turns both off.
- **You stay in control.** You can export a full backup, switch storage modes, or delete your data at any time.

## Where your workspace lives

### Cloud mode (default)

Your workspace — dashboards, widget code and version history, layout, library, links, groups, runtime state, thumbnails, settings, agents, Copilot conversations, and connection metadata — is stored as rows in Nexow's database, readable only by your account (row-level security), and streamed live to your signed-in devices.

Venue API credentials and an optional bring-your-own-key (BYOK) Anthropic key are stored separately, encrypted server-side before they touch the database. A database breach yields only ciphertext. Decrypted credentials are delivered only to your authenticated browser sessions.

On your device, cloud mode keeps only a working mirror (for fast start-up and theming before the network responds). Signing out removes it.

### Privacy mode (opt-in)

Activating privacy mode moves your workspace out of the cloud: everything is written to your browser's origin-isolated storage (IndexedDB + localStorage), verified, and then deleted from Nexow's cloud. Credentials are sealed under a per-device browser key. Nothing workspace-related is uploaded afterwards.

Consequences, stated plainly: your data no longer follows you to other devices; cloud automations (Bots) are paused because their definitions may not live in the cloud (broker credentials attached to bots are deleted and must be re-entered if you return to cloud mode); and your device becomes the only copy — use Settings → Backup.

Your account identity (email, username, profile) and community content remain cloud-hosted in both modes — they are inherently shared features.

### Cookies and local preferences

| Item | Purpose |
|--------|---------|
| `nexow-locale` cookie | Remembers your UI language |
| `sb-*` auth cookies | Your Supabase session |
| `nexow-cookie-consent` (localStorage) | First-run notice acceptance |
| `nexow-share-performance` (localStorage, synced with your settings) | Whether anonymous performance data and error reports may be sent |
| `nexow-ai-mode` (localStorage) | Your AI mode (platform or private); in private mode no error reports are sent |
| Per-window view state (sessionStorage) | Which panels/screens each window shows |

Nexow does not use third-party advertising or cross-site tracking cookies.

## When data leaves your browser

| Feature | What is sent | Why |
|---------|------------------|-----|
| **Workspace storage (cloud mode)** | Your workspace entities, as you edit them | So your account owns your work and every device stays live |
| **AI generation** | Prompts, context you provide, generated code | To create or edit widgets and automations |
| **Market connections** | API credentials and request parameters | To fetch market data or perform broker actions you request |
| **Account** | Email/OAuth identity, username, profile fields, session data | Authentication, profile, community |
| **Problem reports** | The title and details you type, the app version, and — only if you tick the box — diagnostics (browser, page) | Support and debugging |
| **Contact form and newsletter** (website) | Contact form: your name, email, inquiry type and message. Newsletter: your email and where you signed up | To answer you, and to send the newsletter you asked for |
| **Performance data** | One anonymous sample per session: load timings, Core Web Vitals, long-task totals and coarse device buckets (details below) | To find and fix slow loads on real devices |
| **Error reports** | When the app hits an error it did not handle: a scrubbed one-line error message, the app's own code locations, a count, the app version and a device class — at most 10 per session (details below) | To find and fix errors on real devices |

In privacy mode, workspace storage traffic stops entirely; AI and market-connection traffic still occurs when you use those features (some venues require Nexow's server-side proxy because of CORS or venue constraints — credentials transit per-request and are not persisted server-side).

### Anonymous performance data

So that slow loads get fixed where they actually happen, Nexow sends **one anonymous sample per session** when you leave or hide the tab. A sample contains:

- how long the app took to load, and how long each step took (loading your data, laying out the workspace, starting widgets);
- Core Web Vitals (largest contentful paint, layout shift, interaction delay) and how much of the main thread long tasks used;
- coarse device buckets — a device class (phone, tablet, desktop), CPU cores as a range (such as "5–8"), memory as a range, and the connection type (such as "4g") — never exact values;
- the app version, and whether the load started from this device's saved snapshot or from the cloud.

A sample does **not** contain your account, email, IP address, the page or address you were on, your browser's user-agent string, or anything from your workspace, widgets, prompts or connections. Nexow does not read or store the address a sample arrives from. Samples are kept for 90 days and then deleted.

Nothing is sent until you have accepted the cookie notice, never in privacy mode, and never when your browser sends Do Not Track or Global Privacy Control. You can turn it off at any time in Settings → General → Performance data; the choice follows your account to every device. The full list of fields is in `docs/performance-telemetry.md`.

### Anonymous error reports

When the app hits an error it did not handle, Nexow sends an **anonymous error report** a few seconds later (or when you leave or hide the tab), so a broken release gets fixed before you have to tell us. A report contains:

- the error's message — **scrubbed** before it leaves your browser, and again on arrival: web addresses, query strings, email addresses, tokens and API keys, wallet addresses, IP addresses, long numbers and quoted text are removed;
- where in Nexow's own code it happened (file name, line and column of the app's bundled code — never anything from a widget, an extension or another site);
- how many times it happened before the report was sent, the app version, and a device class (phone, tablet, desktop).

A report does **not** contain your account, email, IP address, the page or address you were on, your browser's user-agent string, or anything from your workspace, widgets, prompts or connections. Nexow does not read or store the address a report arrives from. A session sends at most 10 reports, and reports are kept for 30 days and then deleted. Nexow's servers record their own errors the same way, with the same limits.

Error reports follow the same rules as performance data — the cookie notice, privacy mode, Do Not Track, Global Privacy Control and the Settings → General → Performance data switch — and are also never sent while your AI mode is private (bring your own key). The exact contract is in `docs/performance-telemetry.md` ("Error reports").

### Problem reports, contact messages and newsletter signups

When you report a problem, use the contact form on nexow.ai, or join the newsletter, Nexow stores what you submit:

- **Problem reports:** the title and description you write, the app version, and — only if you choose to include them — diagnostics (browser and page). A report is not linked to your account.
- **Contact messages:** your name, email address, inquiry type and message. The message is also emailed to the Nexow inbox it is addressed to, so the team can reply to you.
- **Newsletter signups:** your email address and where you signed up. Signing up again with the same address keeps the original entry.

Each record also keeps the time it arrived, your browser's user-agent string and, for the website forms, the site the form was sent from — to spot abuse. These records cannot be reached through the app or its API; only Nexow operators can read them, with server credentials. To have a record deleted, contact the Nexow team.

## AI and API keys

- **Platform AI mode (default):** AI requests route through Nexow-hosted infrastructure using platform credentials, metered by credits.
- **Private AI mode (BYOK):** your Anthropic key is sent directly from your browser to Anthropic. In cloud mode the key is stored in the encrypted vault; in privacy mode it never leaves your device.

Nexow does not use your private workspace content to train third-party AI models.

## Backups and exports

Settings → Backup exports a JSON backup of your workspace in either mode. Backups can optionally include credentials (passphrase-protected). Treat backup files as sensitive. Importing a backup replaces workspace state, so review what you import.

## Retention and deletion

- **Cloud workspace data:** switching to privacy mode moves it to your device and deletes the cloud rows. Deleting your account removes all rows (they cascade with the account).
- **Local data:** in cloud mode, signing out cleans the device; you can also clear site data in your browser.
- **Account data:** use account settings where available, or contact the Nexow team.
- **Performance samples:** anonymous, not linked to any account, and deleted after 90 days.
- **Error reports:** anonymous, not linked to any account, and deleted after 30 days.
- **Problem reports and contact messages:** kept while they are useful for support; deleted on request.
- **Newsletter signups:** kept until you ask for deletion (contact the Nexow team).

## Security

Nexow uses HTTPS everywhere, row-level security scoped to your account, server-side authenticated encryption for stored credentials, and origin isolation for on-device data. For privacy-mode data, the main security boundary is your browser profile and device. Rotate venue and AI API keys if you suspect they were exposed.

## Children

Nexow is not directed at children under 16, and we do not knowingly collect personal data from children under 16.

## Changes to this policy

We may update this policy as Nexow evolves. The "Last updated" date will change when we make material changes.

## Contact

Questions about privacy? Contact the Nexow team through Settings → General → Report a problem, or through the project support channels.
