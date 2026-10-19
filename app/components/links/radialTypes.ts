// Shared node shape for LinksRadialArt.vue, kept in a plain module (not the .vue
// file itself) so LinksTabList.vue can import the type without relying on Vue SFC
// type-export resolution.

export type LinksRadialKind = 'widget' | 'connection' | 'bot' | 'agent' | 'backend'

export interface LinksRadialNode {
  id: string
  kind: LinksRadialKind
  label: string
  icon?: string
  /** An agent's own accent hex, overriding the kind's default color. */
  accent?: string
  /** Venue / source brand mark (OANDA, Binance, …). */
  logoUrl?: string
  /** How the brand mark should fill its chip. */
  logoFit?: 'cover' | 'contain'
  /** Widget preview (captured thumbnail). */
  imageUrl?: string
  /** Widget id when kind === 'widget' — used to paint that widget's connector logos
   *  when no thumbnail has been captured yet. */
  widgetId?: string
  /** Extra line under the name (status, host, direction). */
  detail?: string
}

export interface LinksRadialEdge {
  from: string
  to: string
  bidirectional?: boolean
}
