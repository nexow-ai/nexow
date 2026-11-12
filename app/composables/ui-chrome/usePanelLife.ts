// When a side panel is really ON SCREEN — the signal a panel's data loads hang off.
//
// PanelStack keeps panels mounted while they are closed (it warms them in the
// background so an open is instant), so "mounted" says nothing about whether
// anyone is looking. Loading a panel's data at mount therefore loaded it at boot,
// for a panel nobody had opened — and loading it on the open CLICK put the fetch
// and its first re-render on the very frames of the slide-in.
//
// The stack publishes two flags per panel through UiPanelScope:
//   settled   — open AND done sliding in: the panel is at rest on screen.
//   activated — has settled at least once (sticky): the panel has really been shown.
//
// Outside a PanelStack (a panel body reused elsewhere, a component test mounting a
// panel on its own) there is no scope, and both helpers fall back to the plain
// behaviour they replace — onMounted, or the panel's own open ref.
import type { ComputedRef, InjectionKey, Ref } from 'vue'
import { computed, inject, onMounted, provide, watch } from 'vue'

export interface PanelLife {
  settled: Readonly<Ref<boolean>>
  activated: Readonly<Ref<boolean>>
}

const PANEL_LIFE: InjectionKey<PanelLife> = Symbol('nexow-panel-life')

/** Called by UiPanelScope, once per panel slot in the stack. */
export function providePanelLife(life: PanelLife): void {
  provide(PANEL_LIFE, life)
}

/** True while the surrounding panel is open and at rest. `fallback` (the panel's
 *  own open ref) answers when there is no stack around. */
export function usePanelSettled(fallback: Readonly<Ref<boolean>>): ComputedRef<boolean> {
  const life = inject(PANEL_LIFE, null)
  return computed(() => (life ? life.settled.value : fallback.value))
}

/**
 * onMounted for panel data: runs `fn` once, after mount AND after the surrounding
 * panel has been opened and finished sliding in — at once if it already has.
 * A panel warmed in the background therefore loads nothing until someone opens it.
 */
export function onPanelActivated(fn: () => void): void {
  const life = inject(PANEL_LIFE, null)
  if (!life) {
    onMounted(fn)
    return
  }
  let mounted = false
  let ran = false
  const run = () => {
    if (ran || !mounted || !life.activated.value) return
    ran = true
    stop()
    fn()
  }
  // Created in setup, so it is torn down with the component.
  const stop = watch(life.activated, run)
  onMounted(() => {
    mounted = true
    run()
  })
}
