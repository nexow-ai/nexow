// useWidgetRoomGrants — the viewer's one-time consents for what a PUBLIC widget
// may do on their behalf, kept PER WIDGET (the local instance id, not the
// lineage: consent is to "this widget on my canvas", and a fresh install should
// re-ask). Two grants exist:
//
//   - room:          join the widget's live shared session — write to the shared
//                    board and appear (name + avatar) in the presence roster.
//                    Passive reads never need it; RLS scopes them server-side.
//   - walletAddress: reveal the connected wallet's public address to the widget.
//
// Transaction proposals are deliberately NOT grantable — every proposeTransfer
// shows the approval modal, with no "remember my choice".
//
// Persisted as a single localStorage map (widgetId → grants), the
// useWidgetChatPrefs shape. Per-device by design: re-asking on a new device is
// the conservative failure mode for a consent store.

import { computed, watch } from 'vue'

export interface WidgetRoomGrants {
  room: boolean
  walletAddress: boolean
}

const STORAGE_KEY = 'nexow-widget-room-grants'
const DEFAULTS: WidgetRoomGrants = { room: false, walletAddress: false }
let _initialized = false

function hydrateEntry(raw: Partial<WidgetRoomGrants> | undefined): WidgetRoomGrants {
  if (!raw || typeof raw !== 'object') return { ...DEFAULTS }
  return {
    room: raw.room === true,
    walletAddress: raw.walletAddress === true
  }
}

export function useWidgetRoomGrants() {
  const all = useState<Record<string, WidgetRoomGrants>>(STORAGE_KEY, () => ({}))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, Partial<WidgetRoomGrants>>
        const out: Record<string, WidgetRoomGrants> = {}
        for (const [wid, entry] of Object.entries(parsed)) out[wid] = hydrateEntry(entry)
        all.value = out
      }
    } catch {}

    watch(all, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) } catch {}
    }, { deep: true })
  }

  function grantsFor(widgetId: string): WidgetRoomGrants {
    return hydrateEntry((all.value ?? {})[widgetId])
  }

  function has(widgetId: string, grant: keyof WidgetRoomGrants): boolean {
    return grantsFor(widgetId)[grant]
  }

  function grant(widgetId: string, key: keyof WidgetRoomGrants): void {
    all.value = { ...all.value, [widgetId]: { ...grantsFor(widgetId), [key]: true } }
  }

  /** Withdraw every grant for a widget (the badge popover's "leave" affordance). */
  function revoke(widgetId: string): void {
    const next = { ...all.value }
    delete next[widgetId]
    all.value = next
  }

  /** Reactive view for UI (the badge popover shows current standing live). */
  function grants(widgetId: string | (() => string)) {
    const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
    return computed(() => grantsFor(id()))
  }

  return { has, grant, revoke, grants }
}
