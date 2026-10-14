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

// Additions apply at once: the screen being slid to has to mount NOW. Removals wait
// for the slide to end and the browser to go idle, so tearing a screen's runtimes
// down never lands on the frames of the transition the user is watching.
const live = ref<ReadonlySet<string>>(new Set())
let cancelEvict: (() => void) | null = null
let evictTimer: ReturnType<typeof setTimeout> | null = null
function scheduleEviction() {
  if (evictTimer || cancelEvict) return
  evictTimer = setTimeout(() => {
    evictTimer = null
    cancelEvict = whenIdle(() => {
      cancelEvict = null
      const keep = wanted.value
      live.value = new Set([...live.value].filter((id) => keep.has(id)))
      // The budget may have moved again while we waited.
      if ([...live.value].some((id) => !wanted.value.has(id))) scheduleEviction()
    }, 1500)
  }, SLIDE_MS + 100)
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
      <DashboardCanvas :dashboard="d" :active="d.id === activeScreenId" />
    </section>
  </div>
</template>
