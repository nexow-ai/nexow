// Each side panel's code is its own async chunk (see PanelStack). This module owns
// the ONE import() per chunk, so the stack (which mounts the panels) and the header
// strip / dock (which fetch a panel's code the moment the pointer heads for its
// button) share the same promise and the same resolved component.
//
// Fetching a chunk is CODE only: no component is created, no setup runs, no data is
// requested. That is what makes it safe to do ahead of an open — a panel's data
// still loads when the panel is opened (see usePanelLife), never before.
//
// Leaf module on purpose: no composables, no app state, no Nuxt imports — just the
// loaders and their cache.
import type { Component } from 'vue'
import { markRaw } from 'vue'

type ChunkLoader = () => Promise<{ default: Component }>

/** Every user-created custom panel renders through ONE component, so one chunk. */
export const CUSTOM_PANEL_CHUNK = 'custom'

const LOADERS: Record<string, ChunkLoader> = {
  copilot: () => import('~/components/copilot/CopilotPanel.vue'),
  account: () => import('~/components/account/AccountPanel.vue'),
  community: () => import('~/components/community/CommunityPanel.vue'),
  marketplace: () => import('~/components/marketplace/MarketplacePanel.vue'),
  library: () => import('~/components/library/LibraryPanel.vue'),
  connectors: () => import('~/components/connections/ConnectionsPanel.vue'),
  settings: () => import('~/components/settings/SettingsPanel.vue'),
  [CUSTOM_PANEL_CHUNK]: () => import('~/components/panels/CustomPanel.vue')
}

/** The chunk a panel id renders from: its own for the catalogue, the shared one
 *  for any custom panel. */
export function panelChunkKey(id: string): string {
  return id !== CUSTOM_PANEL_CHUNK && id in LOADERS ? id : CUSTOM_PANEL_CHUNK
}

const resolved = new Map<string, Component>()
const inflight = new Map<string, Promise<Component>>()

/** The panel's component if its chunk has already arrived — synchronously, so a
 *  panel whose code is in hand mounts in the same frame its open flag flips. */
export function resolvedPanelChunk(id: string): Component | undefined {
  return resolved.get(panelChunkKey(id))
}

/** Fetch (once) and resolve the panel's component. A failed import is not cached
 *  here — the browser caches the rejected module itself, and PanelStack owns the
 *  recovery (a capped app reload). */
export function loadPanelChunk(id: string): Promise<Component> {
  const key = panelChunkKey(id)
  const done = resolved.get(key)
  if (done) return Promise.resolve(done)
  let pending = inflight.get(key)
  if (!pending) {
    pending = LOADERS[key]!().then(
      (mod) => {
        const component = markRaw(mod.default)
        resolved.set(key, component)
        inflight.delete(key)
        return component
      },
      (err: unknown) => {
        inflight.delete(key)
        throw err
      }
    )
    inflight.set(key, pending)
  }
  return pending
}

/** Fire-and-forget fetch of a panel's code ahead of its open (hover/focus intent,
 *  idle prefetch). Errors are left to the stack, which sees them when it mounts. */
export function preloadPanelChunk(id: string): void {
  if (!import.meta.client) return
  void loadPanelChunk(id).catch(() => {})
}
