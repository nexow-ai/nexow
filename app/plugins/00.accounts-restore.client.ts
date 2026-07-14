// Multi-account boot restore — MUST run before supabase-auth.client.ts.
//
// Cloud-mode switches/adds swap in place and never reload; the reload-with-intent
// path survives for privacy-mode ('local' storage_mode) flows and as the fallback
// when an in-place swap fails mid-flight (see useAccounts). Such a reload boots
// with the target's session already restored, but the LOCAL workspace
// (widgets/dashboards/prefs) is still the previous account's. This plugin applies
// the pending intent — restore the target's banked snapshot, or reset to an empty
// workspace for a freshly added account — EARLY, before the workspace useState
// singletons first read storage and before the auth plugin boots the account.
// It also binds the cross-tab swap listener (sibling tabs adopt a switch in
// place). The numeric filename prefix orders it first.

import { restoreAccountsOnBoot } from '~/composables/account/useAccounts'

export default defineNuxtPlugin(async () => {
  await restoreAccountsOnBoot()
})
