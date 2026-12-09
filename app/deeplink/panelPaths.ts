// The panels were, for a while, also PAGES of an app shell: /copilot, /settings,
// /account, /widgets, /connectors, each with its tab as a path segment
// (/settings/themes). That shell is gone — a panel maximized on the canvas is the
// page now (`?full`, see params.ts) — but those addresses are in bookmarks, chats and
// docs, so every one of them still leads to the same place: the canvas, with that
// panel open on that tab, maximized.
//
// PURE, like params.ts: no Vue, no router. The route middleware
// (middleware/panel-pages.global.ts) asks; this answers.
import { FULL_KEY, type DeepLinkQuery, type PanelKey } from '~/deeplink/params'

/** First path segment → the panel it was the page of. */
const PATH_PANELS: Readonly<Record<string, PanelKey>> = {
  copilot: 'copilot',
  settings: 'settings',
  account: 'account',
  widgets: 'library',
  connectors: 'connectors'
}

/** /account/<tab> values that now live in the Community panel (one inbox). */
const ACCOUNT_TO_COMMUNITY: Readonly<Record<string, string>> = {
  inbox: 'notifications',
  notices: 'notifications',
  messages: 'messages',
  contacts: 'messages'
}

export interface PanelPathRedirect {
  path: '/'
  query: DeepLinkQuery
}

/**
 * Where an old panel-page address leads, or null when `path` is not one.
 *
 * `/settings/themes?utm=x` → `/?utm=x&settings=themes&full=settings`. The tab is
 * passed through as it was typed: the deep-link engine already knows what to do
 * with a tab it does not recognise (open the panel where it was), and with the
 * legacy names. Whatever else the query carried is kept.
 */
export function panelPathRedirect(path: string, query: DeepLinkQuery = {}): PanelPathRedirect | null {
  const [first, tab = '', ...rest] = path.split('/').filter(Boolean)
  if (!first || rest.length) return null
  const panel = PATH_PANELS[first]
  if (!panel) return null

  const sub = decodeSegment(tab)

  // The Marketplace is the widgets panel's tab, addressed by its own key.
  if (panel === 'library' && sub === 'marketplace') {
    return { path: '/', query: { ...query, marketplace: '', [FULL_KEY]: 'library' } }
  }

  // What left Account for the Community's one inbox is maximized THERE.
  const moved = panel === 'account' ? ACCOUNT_TO_COMMUNITY[sub] : undefined
  if (moved) {
    return { path: '/', query: { ...query, community: moved, [FULL_KEY]: 'community' } }
  }

  return { path: '/', query: { ...query, [panel]: sub, [FULL_KEY]: panel } }
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment).trim()
  } catch {
    return segment.trim()
  }
}
