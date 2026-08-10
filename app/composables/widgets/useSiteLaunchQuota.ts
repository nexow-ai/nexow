// The one free website a link click may open before the Supporter gate applies.
//
// Web embeds are a paid rung (`insert` → supporter, see ~/billing/webEmbedTiers),
// and that gate is enforced at RENDER time inside useWidgetBridge's
// resolveCheckedWebEmbed — deliberately, because ctx.embed.web is a door of its
// own. That placement is right for AI-written widgets, but it means a free user's
// first link click would produce a widget whose entire content is "Unlock this
// with the Supporter plan": the animation plays, a record is written, a canvas
// slot is spent, and the user has to delete the junk.
//
// So the free taste is modelled as a GRANT on one specific widget id rather than
// as a widening of allows('insert'):
//   - it is bounded — one id per account, and the cap is checked before minting,
//   - it is auditable — you can see exactly which widget was granted,
//   - it cannot be farmed — the ledger is persisted, so a reload mints nothing new.
//
// Note this is the only client-side hole in the `insert` rung, and `insert` has no
// server gate of its own (/api/embeds/web/check is unauthenticated by design,
// because it runs BEFORE an embed is attempted). The two paid rungs
// (serverPreview, remoteBrowser) are untouched and still server-enforced.

import { usePersistedBooleanState, usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'

/** How many website widgets a non-Supporter may open from a link, ever. */
export const FREE_SITE_LAUNCHES = 1

const STORAGE_KEY = 'nexow-site-launch-grants'
const ENABLED_KEY = 'nexow-link-opens-widget'

/**
 * The off switch for the whole behaviour.
 *
 * Deliberately NOT in AppearancePrefs: that bag IS the theme snapshot
 * (~/themes/contract), so a pref living there rides every saved theme and every
 * marketplace theme install — and installing a stranger's palette must not
 * silently change what your links do. This is a plain per-device setting,
 * alongside useTips.
 *
 * Off means links open in a real browser tab, which is also always what
 * ⌘/Ctrl/Shift and middle-click do.
 */
export function useLinkOpensWidget() {
  return usePersistedBooleanState(ENABLED_KEY, true)
}

type Ledger = Record<string, string[]>

function isLedger(v: unknown): v is Ledger {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  return Object.values(v as Record<string, unknown>).every(
    (ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string')
  )
}

export function useSiteLaunchQuota() {
  const grants = usePersistedJsonState<Ledger>(STORAGE_KEY, () => ({}), isLedger)
  const user = useSupabaseUser()

  // Keyed per account so switching users neither shares nor resets the allowance.
  // Signed out gets its own bucket rather than none: the gate still applies, but
  // the taste is not silently withheld from someone who hasn't logged in yet.
  const accountKey = () => user.value?.id ?? 'anon'

  function granted(widgetId: string): boolean {
    return !!widgetId && (grants.value[accountKey()] ?? []).includes(widgetId)
  }

  function remaining(): number {
    return Math.max(0, FREE_SITE_LAUNCHES - (grants.value[accountKey()] ?? []).length)
  }

  /**
   * Spend one free launch on `widgetId`. Returns false when the allowance is
   * gone — the caller must then refuse BEFORE creating anything, so no locked
   * widget ever reaches the canvas.
   */
  function grant(widgetId: string): boolean {
    if (!widgetId) return false
    const key = accountKey()
    const held = grants.value[key] ?? []
    if (held.includes(widgetId)) return true
    if (held.length >= FREE_SITE_LAUNCHES) return false
    // Replace, never mutate — usePersistedJsonState's watch is shallow.
    grants.value = { ...grants.value, [key]: [...held, widgetId] }
    return true
  }

  return { granted, grant, remaining }
}
