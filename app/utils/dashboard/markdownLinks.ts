// A link clicked in markdown the HOST renders must never replace the dashboard.
//
// The dashboard is the one page that cannot be left cheaply: its widgets are live
// sandboxed documents, so a navigation throws all of them away and Back is a cold boot —
// the splash, a 25s+ hydration, every iframe rebuilt. Markdown nonetheless carries links
// the app did not write: a model cites the docs URL it just used to fix a data source,
// GFM turns a bare URL into an anchor, a widget's README links its source. Only the
// Copilot transcript binds `useSiteLaunch().onLinkClick` (open it as a website widget on
// the canvas); the widget-builder chat, the agent run chat, the widget Docs tab and the
// connection docs rendered plain anchors, so one click on any of them left the app.
//
// This is the safety net for all of them, bound once on the document in the BUBBLE phase:
// any handler nearer the link that already took the click (the Copilot's, a component's
// own anchor behaviour) has called preventDefault by the time it gets here and is left
// alone. What reaches this is a click nobody claimed, and the answer is never "navigate
// this tab":
//   * another site        → a new tab, with no opener;
//   * a dashboard link    → applied IN PLACE through the deep-link engine (`/?settings=…`);
//   * any other app page  → a new tab (opening it here would unmount the workspace);
//   * in-page anchors, mailto:, tel: → untouched, they do not navigate the document.
//
// Only while the DASHBOARD is what is showing. The same markdown renders the public docs
// pages (/docs/privacy, /docs/changelog), where following a link in the same tab is the
// whole point and there is no workspace to lose.
//
// Split like app/native/openRequest.ts, whose planner it reuses: the decision is pure, the
// DOM binding is a few lines.
import { planOpenRequest } from '~/native/openRequest'

export type MarkdownLinkAction =
  /** Leave the click to the browser. */
  | { kind: 'default' }
  /** Open this absolute URL in a new tab. */
  | { kind: 'tab'; url: string }
  /** Stay on the dashboard and apply these query keys through the deep-link engine. */
  | { kind: 'query'; query: Record<string, string> }

export function planMarkdownLink(href: string, origin: string, currentPath: string): MarkdownLinkAction {
  const raw = href.trim()
  if (!raw || raw.startsWith('#')) return { kind: 'default' }

  let url: URL
  try {
    url = new URL(raw, origin)
  } catch {
    return { kind: 'default' }
  }
  // mailto:, tel:, sms:… hand off to another app and leave the document where it is.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'default' }

  if (url.origin !== origin) return { kind: 'tab', url: url.href }

  const plan = planOpenRequest(url.href, origin, currentPath)
  if (plan?.kind === 'query') return plan
  return { kind: 'tab', url: url.href }
}

export interface MarkdownLinkDeps {
  origin: string
  currentPath: () => string
  applyQuery: (query: Record<string, string>) => void
  openTab: (url: string) => void
}

/** The click handler. A plain left click only: a modifier or middle click already means
 *  "somewhere else" to the browser, and unlike inside a sandbox the anchor here is real. */
export function createMarkdownLinkHandler(deps: MarkdownLinkDeps): (e: MouseEvent) => void {
  return (e) => {
    if (e.defaultPrevented || e.button !== 0) return
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    // A document page: links are navigation there, and nothing is being protected.
    if (deps.currentPath() !== '/') return

    const target = e.target as Element | null
    const anchor = target?.closest?.('.md-body a[href]') as HTMLElement | null
    if (!anchor) return

    // The RAW attribute: `.href` is already resolved against the page, which would make a
    // relative link look like a same-origin one before it is ever classified.
    const action = planMarkdownLink(anchor.getAttribute('href') ?? '', deps.origin, deps.currentPath())
    if (action.kind === 'default') return

    e.preventDefault()
    if (action.kind === 'tab') deps.openTab(action.url)
    else deps.applyQuery(action.query)
  }
}

let unbind: (() => void) | null = null

/** Bind the handler once for the page's lifetime. Idempotent: every MarkdownBody asks. */
export function guardMarkdownLinks(deps: MarkdownLinkDeps): void {
  if (unbind || typeof document === 'undefined') return
  const handler = createMarkdownLinkHandler(deps)
  document.addEventListener('click', handler)
  unbind = () => document.removeEventListener('click', handler)
}

/** Test hook. */
export function __resetMarkdownLinkGuard(): void {
  unbind?.()
  unbind = null
}
