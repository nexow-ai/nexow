// Multi-account boot restore — MUST run before supabase-auth.client.ts.
//
// A switch/add re-activates the target Supabase session and reloads (see
// useAccounts). The reload boots with the target's session already in the cookie,
// but the LOCAL workspace (widgets/dashboards/prefs) is still the previous
// account's. This plugin applies the pending intent — restore the target's
// snapshot, or reset to an empty workspace for a freshly added account — EARLY,
// before the workspace useState singletons first read storage and before the auth
// plugin runs cloud reconcile. The numeric filename prefix orders it first.

import { restoreAccountsOnBoot } from '~/composables/account/useAccounts'

export default defineNuxtPlugin(async () => {
  await restoreAccountsOnBoot()
})
