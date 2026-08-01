// Which plan unlocks which rung of the web-embed ladder.
//
// Putting a live website on the canvas is not one feature, it's three, and they
// cost wildly different amounts to serve:
//
//   1. `insert`        — a plain <iframe> pointed at the site. Costs us nothing;
//                        works only on sites that permit framing.
//   2. `serverPreview` — we fetch the page, strip every script and hand back
//                        static HTML. Costs one server fetch; the page is dead.
//   3. `remoteBrowser` — a real Chrome running at Browserbase, streamed into an
//                        iframe. Billed by the browser-hour, and the plan caps
//                        how many can run at once.
//
// So the gate is graded, not binary: Supporter buys the free rung, Sponsor buys
// the two that spend money. This is the ONE table both sides read — the client
// to decide what to offer, the routes to decide what to serve — because a
// client-side gate on something we pay for is a suggestion.
//
// Pure + DOM-free, exactly like ~/billing/entitlements, so server/utils can
// import it.

import { meetsTier, type AppearanceTier } from './entitlements'

export const WEB_EMBED_FEATURE_TIER = {
  /** Create a web element at all — and use `ctx.embed.web` from widget code. */
  insert: 'supporter',
  /** Sanitised static-HTML fallback for sites that refuse to be framed. */
  serverPreview: 'sponsor',
  /** Browserbase session + live view — the one that browses ANY site. */
  remoteBrowser: 'sponsor'
} as const satisfies Record<string, AppearanceTier>

export type WebEmbedFeature = keyof typeof WEB_EMBED_FEATURE_TIER

export function webEmbedTier(feature: WebEmbedFeature): AppearanceTier {
  return WEB_EMBED_FEATURE_TIER[feature]
}

/** True when an account on `tier` may use `feature`. Ordered, so a Sponsor
 *  clears a Supporter gate — never an equality check. */
export function webEmbedEntitled(tier: AppearanceTier, feature: WebEmbedFeature): boolean {
  return meetsTier(tier, WEB_EMBED_FEATURE_TIER[feature])
}
