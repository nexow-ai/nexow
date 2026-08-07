// Shared node shape for LinksRadialArt.vue, kept in a plain module (not the .vue
// file itself) so LinksTabList.vue can import the type without relying on Vue SFC
// type-export resolution.

export type LinksRadialKind = 'widget' | 'connection' | 'bot' | 'agent'

export interface LinksRadialNode {
  id: string
  kind: LinksRadialKind
  label: string
  icon?: string
  /** An agent's own accent hex, overriding the kind's default color. */
  accent?: string
}
