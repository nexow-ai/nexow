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
// Persisted as a single localStorage map (`<userId>:<widgetId>` → grants), the
// useWidgetChatPrefs shape. Two scopings matter:
//   - PER DEVICE, by design: re-asking on a new device is the conservative
//     failure mode for a consent store.
//   - PER ACCOUNT: the app switches accounts without a reload, and a consent is
//     one person's, not a browser's. Keying on the signed-in user means the
//     next person on a shared machine is asked again rather than silently
//     presence-tracked into a public roster under someone else's grant.

import { computed, effectScope, watch } from 'vue'
import { useAuth } from '~/composables/account/useAuth'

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
  const auth = useAuth()

  /** Consents belong to a person, not a browser profile. Signed-out viewers
   *  can't hold one anyway (every gated op needs an account), but they get
   *  their own bucket rather than sharing the last signed-in user's. */
  function scopedKey(widgetId: string): string {
    return `${auth.userId.value ?? 'anon'}:${widgetId}`
  }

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

    // Detached scope: this composable is first called from whichever component
    // happens to mount first (a widget Runtime, or the badge). A watcher
    // registered in that scope stops when THAT component unmounts, and the
    // module-level `_initialized` latch means nothing re-registers it — so
    // later grants, and worse, later REVOCATIONS, would never reach disk and a
    // withdrawn consent would come back on the next reload.
    effectScope(true).run(() => {
      watch(all, (v) => {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) } catch {}
      }, { deep: true })
    })
  }

  function grantsFor(widgetId: string): WidgetRoomGrants {
    return hydrateEntry((all.value ?? {})[scopedKey(widgetId)])
  }

  function has(widgetId: string, grant: keyof WidgetRoomGrants): boolean {
    return grantsFor(widgetId)[grant]
  }

  function grant(widgetId: string, key: keyof WidgetRoomGrants): void {
    all.value = { ...all.value, [scopedKey(widgetId)]: { ...grantsFor(widgetId), [key]: true } }
  }

  /** Withdraw every grant for a widget (the badge popover's "leave" affordance). */
  function revoke(widgetId: string): void {
    const next = { ...all.value }
    delete next[scopedKey(widgetId)]
    all.value = next
  }

  /** Reactive view for UI (the badge popover shows current standing live). */
  function grants(widgetId: string | (() => string)) {
    const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
    return computed(() => grantsFor(id()))
  }

  return { has, grant, revoke, grants }
}
