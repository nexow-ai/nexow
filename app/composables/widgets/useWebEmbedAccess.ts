// What this account may do with a web element — the client half of the gate whose
// authority lives in server/utils/webEmbedAccess.ts.
//
// One composable rather than a `has('sponsor')` sprinkled through three components,
// because "which plan buys which rung" is a product decision that has to be able to
// change in one place, and because the copy has to agree with it: a button that says
// Sponsor while the server enforces Supporter is worse than either rule on its own.
//
// This decides what to OFFER. The routes decide what to SERVE — the two paid rungs
// spend real money (a server fetch, a metered browser), so nothing here is load-
// bearing for cost. What it is load-bearing for is honesty: never show someone a
// button that will 402, and never make a lock a dead end.

import { computed, getCurrentInstance } from 'vue'
import { useI18n } from '#imports'
import { webEmbedEntitled, webEmbedTier, type WebEmbedFeature } from '~/billing/webEmbedTiers'
import { useCredits } from '~/composables/account/useCredits'

export function useWebEmbedAccess() {
  // Instance-safe translator, the useCopilot pattern: this is reached through
  // useWidgetBridge, which a test harness may build outside a component — and there
  // vue-i18n's useI18n() throws "Must be called at the top of a `setup` function".
  // The app has no component-local messages, so the global scope is identical either
  // way. Keeping it optional also means the gate can never be the reason a widget
  // runtime fails to construct.
  const t = getCurrentInstance()
    ? useI18n({ useScope: 'global' }).t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t
  const { tier, promptUpgrade } = usePremiumUi()

  function allows(feature: WebEmbedFeature): boolean {
    return webEmbedEntitled(tier.value, feature)
  }

  /** The plan that unlocks `feature`, named the way the plans page names it. */
  function planName(feature: WebEmbedFeature): string {
    return t(`themes.editor.tier.${webEmbedTier(feature)}`)
  }

  /** One sentence for a locked surface: what it costs, in the user's language. */
  function lockedHint(feature: WebEmbedFeature): string {
    return t('themes.editor.tier.lockedHint', { tier: planName(feature) })
  }

  /** The message a widget's own code gets back when it asks for a rung it can't
   *  have — it surfaces inside the widget, so it has to explain itself alone. */
  function lockedMessage(feature: WebEmbedFeature): string {
    return t('widget.web.tierRequired', { tier: planName(feature) })
  }

  return {
    /** Put a web element on the canvas at all, and use `ctx.embed.web`. */
    canInsert: computed(() => allows('insert')),
    /** Sanitised static-HTML fallback for a site that refuses to be framed. */
    canServerPreview: computed(() => allows('serverPreview')),
    /** The remote browser — the rung that can show anything. */
    canRemoteBrowser: computed(() => allows('remoteBrowser')),
    allows,
    planName,
    lockedHint,
    lockedMessage,
    /** Open the plans page. Paired with every refusal, never used alone. */
    promptUpgrade,
    /** Resolves once the account's plan has loaded. A refusal read before that is the
     *  boot default talking, not the account: check again after this. */
    ready: () => useCredits().ready()
  }
}
