<script setup lang="ts">
// Side panels mounted once; push vs overlay is a CSS positioning change only so
// toggling overlay never tears down heavy panel trees (Agents/Bots graphs, etc.).
// DOM order matches PANEL_ACTIONS in usePanels.ts (strip left → right).
//
// WHEN "ONCE" HAPPENS. Rendering all ten on the first tick linked every panel tree
// — Community's feed, Bots' editors, Settings' every tab — into the ENTRY chunk and
// mounted them before the dashboard the user actually booted onto. That entry chunk
// is what a phone has to download, parse and run before anything paints, and iOS
// gives a WKWebView tab a far tighter budget than desktop Chrome does. So each panel
// is now an async chunk (the `Lazy` prefix compiles to its own dynamic import) and
// the stack mounts them on the browser's first idle slice — the same warm-up trick
// useWidgetsActive plays on the screens you are not looking at.
//
// A panel that is ALREADY OPEN when the stack first renders (persisted open state,
// or a deep link) mounts immediately: making someone wait for idle to see the panel
// they left open would be a regression they can see.
//
// This is a boot ORDERING change, not a v-if on open state. Once a panel is mounted
// it stays mounted, so the invariant above — and every scroll position and graph
// behind it — is exactly as it was.
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

defineProps<{
  overlay: boolean
}>()

const { isPanelOpen } = usePanelBehavior()

/** Hard deadline for the warm-up. A hidden tab may never go idle in the way
 *  requestIdleCallback wants, and panels that never mount are worse than panels
 *  that mount during a busy frame: the account's connection-request badge and the
 *  bots inbox count are loaded by their panels at mount. */
const WARMUP_DEADLINE_MS = 1_000

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
}

/** Run `cb` on the next idle slice, or at the deadline — whichever comes first. */
function whenIdle(cb: () => void): void {
  let fired = false
  const once = () => {
    if (fired) return
    fired = true
    cb()
  }
  const w = window as IdleWindow
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(once, { timeout: WARMUP_DEADLINE_MS })
  setTimeout(once, WARMUP_DEADLINE_MS)
}

/** Every panel mounts from here on. */
const warm = ref(false)
onMounted(() => whenIdle(() => { warm.value = true }))

/** Panels that opened before the warm-up did. Sticky: a panel opened and closed
 *  again inside that window must not be torn down and rebuilt at idle. */
const opened = reactive<Record<string, boolean>>({})
watch(
  () => PANEL_ACTIONS.map(a => isPanelOpen(a.id)),
  (states) => {
    if (warm.value) return
    PANEL_ACTIONS.forEach((a, i) => { if (states[i]) opened[a.id] = true })
  },
  { immediate: true }
)

const mounts = (id: string) => warm.value || opened[id] === true
</script>

<template>
  <!-- z-[70]: above the header (z-50), bottom dock (z-35) and toolbar dock
       (z-30) in both push and overlay, so their glows never paint over panel
       chrome. The chrome accent (z-80) sits above the stack on purpose: its
       comet continues across the panels' borders (left edge + title-bar rule)
       while the static rule still stops at the app column. -->
  <div
    class="chrome-panel-stack flex shrink-0 transition-[top,box-shadow] duration-200 ease-out"
    :class="overlay
      ? 'chrome-panel-stack--overlay fixed top-(--nexow-chrome-bar-size) bottom-0 right-0 z-[70] h-auto'
      : 'relative z-[70] h-full'"
  >
    <!-- Same order as PANEL_ACTIONS (strip left → right). v-if gates the FIRST
         mount only (see the header) — Vue keeps the template's order as each
         one arrives, so a panel that mounts early can't jump the queue. -->
    <LazyLibraryPanel v-if="mounts('library')" />
    <LazyBotsPanel v-if="mounts('bots')" />
    <LazyAgentsPanel v-if="mounts('agents')" />
    <LazyCopilotPanel v-if="mounts('copilot')" />
    <LazyAccountPanel v-if="mounts('account')" />
    <LazyCommunityPanel v-if="mounts('community')" />
    <LazyMarketplacePanel v-if="mounts('marketplace')" />
    <LazyConnectionsPanel v-if="mounts('connectors')" />
    <LazyThemesPanel v-if="mounts('themes')" />
    <LazySettingsPanel v-if="mounts('settings')" />
  </div>
</template>
