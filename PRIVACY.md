# Privacy policy

**Last updated:** 8 July 2026

Nexow is a local-first workspace for building dashboards, widgets, automations, and market-data connections. You can use the product without an account. In that default mode, your workspace is stored in your browser and stays on your device unless you choose a feature that sends data elsewhere.

This policy explains what Nexow stores, when data leaves your browser, and the choices you have.

## The short version

- **Local-first by default.** Dashboards, widgets, layout, runtime state, and connector settings live in browser storage.
- **Accounts are optional.** Signing in enables profile, community, and optional cloud-sync features.
- **Credentials stay local unless you opt in.** Venue keys and BYOK AI keys are stored in IndexedDB. You decide whether to include them in backups or cloud sync.
- **No ad tracking.** Nexow does not use third-party advertising cookies or sell personal data.
- **You stay in control.** You can export, delete, or clear your local workspace data from your browser.

## What is stored locally

### IndexedDB

Nexow uses origin-isolated IndexedDB databases for data that needs structured storage:

- **Dashboards and widgets:** generated code, layout, runtime state, links, and library entries.
- **Connections:** market venue configuration and API credentials you add.
- **Settings and secrets:** including an optional bring-your-own-key (BYOK) Anthropic key for private AI mode.

This data is available to the Nexow app running on the same origin. Other websites cannot read it, but any script that legitimately runs inside the Nexow origin can access the app's storage. Keep your browser, extensions, and device secure.

### localStorage

Nexow uses localStorage for non-secret preferences under `nexow-` and `nexow:` keys, such as:

- Appearance, theme, and panel-layout choices
- Keyboard shortcut overrides
- Locale preference mirrored from the language cookie
- First-run cookie notice acceptance (`nexow-cookie-consent`)
- Cloud-sync bookkeeping when you use an account, such as device id, revision, and checksums

localStorage does **not** hold venue API secrets; those are stored in IndexedDB.

### Cookies

Nexow uses first-party cookies only for product behavior:

| Cookie | Purpose | Duration |
|--------|---------|----------|
| `nexow-locale` | Remembers your selected UI language | Persistent until cleared |

The cookie banner acceptance is stored in localStorage as `nexow-cookie-consent`, not in a cookie. Nexow does not use third-party advertising or cross-site tracking cookies.

## When data can leave your browser

Data leaves your browser only when you use features that need an external service:

| Feature | What may be sent | Why |
|---------|------------------|-----|
| **AI generation** | Prompts, context you provide, and generated code | To create or edit widgets and automations |
| **Market connections** | API credentials and request parameters | To fetch market data or perform broker actions you request |
| **Optional account** | Email/OAuth identity, username, profile fields, session data | To authenticate you and power profile/community features |
| **Optional cloud sync** | Workspace snapshots and, only if accepted, sealed credential payloads | To restore your workspace on another device |
| **Problem reports** | The details you choose to submit | To help us investigate bugs or support requests |

## Accounts and cloud sync

You can use Nexow without signing in. If you create an account, authentication is handled by Supabase and may involve email or OAuth providers such as Google, Apple, or GitHub.

Cloud sync is optional. When enabled, Nexow can upload workspace snapshots so you can recover or move your workspace across devices. Credential sync is handled separately: you are asked before credentials are stored in the cloud, and credential payloads can be sealed before upload.

You can disable sync from Settings. Local browser data remains local unless you clear it or replace it with an imported backup.

## AI and API keys

- **Private AI mode:** your Anthropic API key is stored in browser IndexedDB and sent directly from your browser to Anthropic.
- **Platform AI mode:** AI requests may route through Nexow-hosted infrastructure using platform credentials.
- **Venue keys:** broker and market-data credentials are stored locally in IndexedDB. Some venues can be called directly from the browser; others require Nexow's server-side proxy because of CORS or venue API constraints.

Nexow does not use your private workspace content to train third-party AI models.

## Backups and exports

Settings -> Backup lets you export a JSON backup of your workspace. Backups can optionally include credentials. If you include credentials, treat the backup file as sensitive: store it securely and do not share it publicly.

Importing a backup can replace local workspace state, so review what you import.

## Retention and deletion

- **Local data:** clear site data for Nexow in your browser to remove local IndexedDB, localStorage, and cookies.
- **Backups:** delete exported backup files from wherever you stored them.
- **Cloud sync data:** disable sync and remove synced snapshots from account settings where available.
- **Account data:** use account settings where available, or contact the Nexow team if you need help deleting account data.

## Security

Nexow uses HTTPS, browser origin isolation, and opt-in credential handling for cloud features. For local data, the main security boundary is your browser profile and device. If your device, browser extension environment, or Nexow origin is compromised, local credentials may be at risk.

Rotate venue and AI API keys if you suspect they were exposed.

## Children

Nexow is not directed at children under 16, and we do not knowingly collect personal data from children under 16.

## Changes to this policy

We may update this policy as Nexow evolves. The "Last updated" date will change when we make material changes.

## Contact

Questions about privacy? Contact the Nexow team through Settings -> General -> Report a problem, or through the project support channels.
