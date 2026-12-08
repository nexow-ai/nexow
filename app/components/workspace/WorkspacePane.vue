<script setup lang="ts">
import type { Workspace } from '~/composables/widgets/useDashboards'
import { defaultLiveBudget, pickLiveScreens } from '~/widgets/screenBudget'
import { whenIdle } from '~/utils/idle'
import { holdWidgetMounts } from '~/widgets/mountQueue'

// One workspace pane = the horizontal track of that workspace's screens, sliding
// like OS workspaces (unchanged from the previous single-track app.vue layout).
// The vertical workspace slide lives one level up in app.vue.
const props = withDefaults(defineProps<{ workspace: Workspace; active?: boolean }>(), { active: true })

// Tell descendant widgets whether this pane is the visible workspace, so off-screen
// panes render placeholders instead of live iframes (SCALABILITY_FINDINGS #13).
provideWidgetsActive(computed(() => props.active))

// Active screen is per-WINDOW (sessionStorage), not a field on the shared workspace —
// so each monitor's window shows its own screen within the same workspace content.
const { activeScreenIdFor } = useDashboards()
const activeScreenId = computed(() => activeScreenIdFor(props.workspace.id))

const count = computed(() => props.workspace.dashboards.length)
// Screens slide along whichever bar lists them: sideways under the header tabs, or
// up and down when the theme moves them to the rail (useChromeLayout).
const { workspacesInHeader: vertical } = useChromeLayout()
const activeIndex = computed(() =>
  Math.max(0, props.workspace.dashboards.findIndex((d) => d.id === activeScreenId.value))
)

// ---- which off-screen screens keep their runtimes ----------------------------
//
// Every screen stays MOUNTED (the slide needs its box), but only the screens inside
// the live budget keep their widgets' sandboxes — see ~/widgets/screenBudget for why.
// Recency is this pane's: the screens this window has shown, most recent first.
const SLIDE_MS = 500
const RECENT_CAP = 32
const recent = ref<string[]>([])
watch(
  activeScreenId,
  (id) => {
    if (!id) return
    recent.value = [id, ...recent.value.filter((x) => x !== id)].slice(0, RECENT_CAP)
  },
  { immediate: true }
)
const budget = import.meta.client ? defaultLiveBudget() : Number.POSITIVE_INFINITY
const wanted = computed(() =>
  pickLiveScreens(
    props.workspace.dashboards.map((d) => ({ id: d.id, widgets: d.widgets.length })),
    activeScreenId.value,
    recent.value,
    budget
  )
)

// Additions apply at once: the screen being slid to has to mount NOW. Removals wait —
// a grace period, then an idle slice. The budget's answer shifts with every switch
// (the screen just left starts counting, the new screen's neighbours join), and acting
// on each shift tore screens down and rebuilt them as the user flipped back and forth:
// measured, a switch back re-mounted three screens and their widgets in one 580ms task.
// A screen has to stay outside the budget for the whole grace period to be let go, so
// flipping between screens costs nothing and a sustained move away still frees them.
const EVICT_GRACE_MS = 20_000
const live = ref<ReadonlySet<string>>(new Set())
let cancelEvict: (() => void) | null = null
let evictTimer: ReturnType<typeof setTimeout> | null = null
/** Drop one screen that has fallen out of the budget, then the next on a later idle
 *  slice. Tearing three down in one task was an 800ms freeze. The follow-up must not
 *  call `scheduleEviction`: that would charge every later screen the grace period again. */
function evictOne() {
  const keep = wanted.value
  const gone = [...live.value].find((id) => !keep.has(id))
  if (gone === undefined) return
  live.value = new Set([...live.value].filter((id) => id !== gone))
  if ([...live.value].some((id) => !wanted.value.has(id))) {
    cancelEvict = whenIdle(() => { cancelEvict = null; evictOne() }, 1500)
  }
}
function scheduleEviction() {
  if (evictTimer || cancelEvict) return
  evictTimer = setTimeout(() => {
    evictTimer = null
    cancelEvict = whenIdle(() => {
      cancelEvict = null
      evictOne()
    }, 1500)
  }, EVICT_GRACE_MS)
}
watch(
  wanted,
  (w) => {
    const next = new Set(live.value)
    let grew = false
    for (const id of w) if (!next.has(id)) { next.add(id); grew = true }
    if (grew) live.value = next
    if ([...next].some((id) => !w.has(id))) scheduleEviction()
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  if (evictTimer) clearTimeout(evictTimer)
  cancelEvict?.()
})
provideScreenLiveSet(live)

// ---- dormant screens ------------------------------------------------------------
//
// A screen outside the live set holds placeholders only, so it is also taken out of
// layout and paint (`content-visibility: hidden`, see .screen-dormant). A slide lifts
// that for the screens next to each end, including the neighbour just outside the
// travelled range: that neighbour sits against the edge the track eases onto, and
// leaving it dormant paints a blank seam.
const slide = ref<{ from: number; to: number } | null>(null)
let slideTimer: ReturnType<typeof setTimeout> | null = null
watch(activeIndex, (to, from) => {
  if (slideTimer) clearTimeout(slideTimer)
  // No sandbox boots under the slide (see mountQueue.holdWidgetMounts).
  holdWidgetMounts(SLIDE_MS + 60)
  slide.value = { from: Math.min(from, to), to: Math.max(from, to) }
  slideTimer = setTimeout(() => { slideTimer = null; slide.value = null }, SLIDE_MS + 60)
})
onBeforeUnmount(() => { if (slideTimer) clearTimeout(slideTimer) })

function dormant(id: string, index: number): boolean {
  if (id === activeScreenId.value || live.value.has(id)) return false
  const s = slide.value
  // Within one screen of either end, including the neighbour just outside [from, to].
  // `from - 1` is that neighbour on the low side (`to + 1` on the high side); the
  // range bounds must not put it back to sleep. The middle of a long jump stays
  // dormant: lifting every screen the track passes meant a full style and layout of
  // each subtree inside the 500ms slide — a jump across the tab strip dropped 38% of
  // its frames. A middle screen is a strip the track crosses in a few frames.
  if (s && (Math.abs(index - s.from) <= 1 || Math.abs(index - s.to) <= 1)) return false
  return true
}

// ---- which screens get a canvas at all ---------------------------------------
//
// A screen outside the live set does not render its boxes either. Every box is a
// header, a menu, a body and a hundred-odd nodes of chrome, and building one for
// every widget on every screen of every workspace was the "mount" phase of the boot
// — four to six seconds and 70k DOM nodes for a workspace of a dozen screens, most of
// it for canvases nobody had looked at. Those screens are an empty strip on the track
// until they come into the live set (slid to, or next to the screen on display);
// the canvas then mounts in a few milliseconds and its widgets boot behind their
// posters, exactly as they do on a cold boot. A pane that is not the visible
// workspace keeps only the screen it is on, so a workspace switch has something to
// slide in while the rest of that pane catches up.
// ADMITTED ONE PER IDLE SLICE. Being in the live set says a screen may hold its
// runtimes; being admitted says its canvas is mounted. The screen on display is
// admitted at once. Its neighbours used to mount in the same flush — and a pane
// becoming the visible workspace mounted every live-set canvas it had at once: on a
// production build, a cold switch into the Examples workspace was seven long tasks
// (455ms, a 224ms worst event, 37% dropped frames) for screens nobody was looking at
// yet. Now one canvas per idle slice, and only while this pane is on display.
const admitted = ref<ReadonlySet<string>>(new Set())
let stopAdmit: (() => void) | null = null
function admitNext() {
  stopAdmit?.()
  stopAdmit = null
  // Nothing mounts under a slide: the track is a compositor transform and stays
  // smooth only if the main thread is free; neighbours join once it lands.
  if (!props.active || slide.value) return
  const pending = [...live.value].filter((id) => id !== activeScreenId.value && !admitted.value.has(id))
  if (!pending.length) return
  stopAdmit = whenIdle(() => {
    stopAdmit = null
    const next = new Set(admitted.value)
    next.add(pending[0]!)
    admitted.value = next
    admitNext()
  }, 150)
}
watch(slide, (s) => { if (!s) admitNext() })
watch([live, () => props.active, activeScreenId], () => {
  // Evicted screens leave the admitted set too, so a return mounts them afresh.
  if ([...admitted.value].some((id) => !live.value.has(id))) {
    admitted.value = new Set([...admitted.value].filter((id) => live.value.has(id)))
  }
  admitNext()
}, { immediate: true })
onBeforeUnmount(() => { stopAdmit?.(); stopAdmit = null })

function rendered(id: string): boolean {
  if (id === activeScreenId.value) return true
  return props.active && live.value.has(id) && admitted.value.has(id)
}
</script>

<template>
  <div
    class="flex transition-transform duration-500 ease-out"
    :class="vertical ? 'w-full flex-col' : 'h-full'"
    :style="vertical
      ? { height: `${count * 100}%`, transform: `translateY(-${activeIndex * (100 / count)}%)` }
      : { width: `${count * 100}%`, transform: `translateX(-${activeIndex * (100 / count)}%)` }"
  >
    <!-- `relative` is the canvas's containing block. The canvas is taken out of
         flow (`absolute inset-0`) so turning scroll on — which swaps the canvas
         to overflow:auto — cannot shrink it to the widgets. `min-h-0` keeps a
         flex item's content minimum from stretching this screen past the pane. -->
    <section
      v-for="(d, i) in workspace.dashboards"
      :key="d.id"
      class="relative min-h-0 shrink-0"
      :class="[vertical ? 'w-full' : 'h-full', dormant(d.id, i) ? 'screen-dormant' : undefined]"
      :style="vertical ? { height: `${100 / count}%` } : { width: `${100 / count}%` }"
    >
      <!-- `active` marks the visible screen; the canvas ANDs it with the pane's
           provided workspace-active flag to gate its widgets' live runtimes. -->
      <DashboardCanvas v-if="rendered(d.id)" :dashboard="d" :active="d.id === activeScreenId" />
      <div v-else class="h-full w-full" />
    </section>
  </div>
</template>
