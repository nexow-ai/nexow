<script setup lang="ts">
import type { Workspace } from '~/composables/widgets/useDashboards'
import { defaultLiveBudget, pickLiveScreens } from '~/widgets/screenBudget'
import { whenIdle } from '~/utils/idle'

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
function scheduleEviction() {
  if (evictTimer || cancelEvict) return
  evictTimer = setTimeout(() => {
    evictTimer = null
    cancelEvict = whenIdle(() => {
      cancelEvict = null
      // ONE screen per idle slice: tearing a screen down is a canvas, its boxes and
      // every sandbox document going away in one task, and three at once was an
      // 800ms freeze landing on whatever the user was doing by then.
      const keep = wanted.value
      const gone = [...live.value].find((id) => !keep.has(id))
      if (gone === undefined) return
      live.value = new Set([...live.value].filter((id) => id !== gone))
      // Any more to let go (or the budget moved again while we waited): next slice.
      if ([...live.value].some((id) => !wanted.value.has(id))) {
        cancelEvict = whenIdle(() => { cancelEvict = null; scheduleEviction() }, 1500)
      }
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
// layout and paint (`content-visibility: hidden`, see .screen-dormant). Not while a
// slide is passing over it: the track moves through every screen between the one
// that was shown and the one being shown, and a skipped screen is a blank strip.
const slide = ref<{ from: number; to: number } | null>(null)
let slideTimer: ReturnType<typeof setTimeout> | null = null
watch(activeIndex, (to, from) => {
  if (slideTimer) clearTimeout(slideTimer)
  slide.value = { from: Math.min(from, to), to: Math.max(from, to) }
  slideTimer = setTimeout(() => { slideTimer = null; slide.value = null }, SLIDE_MS + 60)
})
onBeforeUnmount(() => { if (slideTimer) clearTimeout(slideTimer) })

function dormant(id: string, index: number): boolean {
  if (id === activeScreenId.value || live.value.has(id)) return false
  const s = slide.value
  if (s && index >= s.from && index <= s.to) return false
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
function rendered(id: string): boolean {
  if (id === activeScreenId.value) return true
  return props.active && live.value.has(id)
}
</script>

<template>
  <div
    class="flex h-full transition-transform duration-500 ease-out"
    :style="{
      width: `${count * 100}%`,
      transform: `translateX(-${activeIndex * (100 / count)}%)`
    }"
  >
    <section
      v-for="(d, i) in workspace.dashboards"
      :key="d.id"
      class="h-full shrink-0"
      :class="dormant(d.id, i) ? 'screen-dormant' : undefined"
      :style="{ width: `${100 / count}%` }"
    >
      <!-- `active` marks the visible screen; the canvas ANDs it with the pane's
           provided workspace-active flag to gate its widgets' live runtimes. -->
      <DashboardCanvas v-if="rendered(d.id)" :dashboard="d" :active="d.id === activeScreenId" />
      <div v-else class="h-full w-full" />
    </section>
  </div>
</template>
