<script setup lang="ts">
import { useWorkspaceSession } from '~/composables/account/rehydrateWorkspace'
import { kwamiVoiceLive } from '~/kwami/voice/voiceLive'
import { startScreenPictures } from '~/composables/library/useScreenPictures'

const { workspaces, activeWorkspaceIndex } = useDashboards()
const { revision: workspaceSession } = useWorkspaceSession()

const wsCount = computed(() => workspaces.value.length)
// Only the visible workspace mounts its widgets' live iframes; off-screen panes
// render placeholders (see useWidgetsActive / SCALABILITY_FINDINGS #13).
const activeWorkspaceId = computed(() => workspaces.value[activeWorkspaceIndex.value]?.id)

// A workspace pane that is not on display renders placeholders only (its mount gate is
// false), so it is also taken out of layout and paint — except while the vertical slide
// is passing over it, or it would be a blank band mid-transition. Same rule as the
// pane applies to its own screens; see ~/widgets/screenBudget and .screen-dormant.
const WORKSPACE_SLIDE_MS = 500
const wsSlide = ref<{ from: number; to: number } | null>(null)
let wsSlideTimer: ReturnType<typeof setTimeout> | null = null
watch(activeWorkspaceIndex, (to, from) => {
  if (wsSlideTimer) clearTimeout(wsSlideTimer)
  wsSlide.value = { from: Math.min(from, to), to: Math.max(from, to) }
  wsSlideTimer = setTimeout(() => { wsSlideTimer = null; wsSlide.value = null }, WORKSPACE_SLIDE_MS + 60)
})
onBeforeUnmount(() => { if (wsSlideTimer) clearTimeout(wsSlideTimer) })

// Backstop: the shell never scrolls. If anything still shunts it (a node that became
// a scroll container), put it back instead of leaving the header out of reach.
function resetShellScroll(e: Event) {
  const el = e.target
  if (!(el instanceof HTMLElement)) return
  if (el === document.body || el.id === '__nuxt' || el.classList.contains('chrome-app-column') || el === el.closest('#__nuxt > *')) {
    el.scrollTop = 0
    el.scrollLeft = 0
  }
}
onMounted(() => window.addEventListener('scroll', resetShellScroll, true))
onBeforeUnmount(() => window.removeEventListener('scroll', resetShellScroll, true))
function workspaceDormant(index: number): boolean {
  if (index === activeWorkspaceIndex.value) return false
  const s = wsSlide.value
  return !(s && index >= s.from && index <= s.to)
}

useAppShortcuts()

// Each screen's picture for the Screens tab, retaken in the background after it changes.
// Started here (only the workspace has screens) but owned by a detached scope, so it
// outlives this page's unmounts.
startScreenPictures()

const { copilotOpen, copilotTab } = useCopilotPanel()
const kwamiTabVisible = computed(() => copilotOpen.value && copilotTab.value === 'kwami')
// "Hey Nexow" re-arms on every visit where the user turned it on (and the mic is granted).
useKwamiWakeWord()

// Layout reads only. The coordinator's global watches are wired at the app root
// (app.vue) — this page unmounts on navigation/account switches, so it must NOT be the
// scope that owns them. `overlayActive` drives whether open panels push or float over the
// dashboard (see the wrapper below).
const { overlayActive, openPanelsWidth, isPhone } = usePanelBehavior()
// Theme layout: the header may sit on the bottom edge and the rail on the right.
// The data attributes let main.css turn the tabs over to match.
const { headerBottom, railRight, workspacesInHeader } = useChromeLayout()
// With the workspaces in the header (and the screens in the rail) each list slides
// along its own bar: workspaces sideways here, screens up and down in WorkspacePane.
const railKind = computed(() => (workspacesInHeader.value ? 'screen' : 'workspace'))
const route = useRoute()
const { closeCommunity } = useCommunity()

// Ease the app column wider when overlay floats panels so the header's
// ResizeObserver ramps width instead of jumping (pairs with staged release).
const overlayMargin = ref(0)

watch(overlayActive, (on) => {
  if (on) {
    overlayMargin.value = openPanelsWidth.value
    nextTick(() => { overlayMargin.value = 0 })
  }
  else {
    overlayMargin.value = 0
  }
})

watch(
  () => route.path,
  (path) => {
    if (path !== '/') closeCommunity()
  }
)
</script>

<template>
  <div
    class="relative flex h-full overflow-clip bg-default text-default"
    :data-header="headerBottom ? 'bottom' : undefined"
    :data-rail="railRight ? 'right' : undefined"
  >
    <!-- App column: header on top, then [rail | canvas] below it. In overlay
         mode the side panels float inside that row, so the header keeps full
         width; in push mode they're root-level siblings of this column (below),
         so opening one shrinks the column — header and canvas together (the
         pre-overlay behavior). `relative` anchors the header's top-edge reveal
         strip in auto-hide mode. -->
    <div
      class="chrome-app-column relative flex min-w-0 flex-1 transition-[margin] duration-200 ease-out"
      :class="headerBottom ? 'flex-col-reverse' : 'flex-col'"
      :style="overlayActive ? { marginRight: `${overlayMargin}px` } : undefined"
    >
      <HeaderBar />

      <!-- Under-header row: the workspace rail sits below the header.
           `relative` anchors the rail's overlay + left-edge reveal strip in
           auto-hide mode. On phones the rail is dropped entirely — workspaces are
           reached from the header logo's popover instead (see HeaderBar). -->
      <div class="relative flex min-h-0 flex-1" :class="railRight ? 'flex-row-reverse' : undefined">
        <WorkspaceRail v-if="!isPhone" :key="railKind" :kind="railKind" />

        <!-- data-tour: the onboarding spotlight anchors here (app/onboarding/script.ts).
             `overflow-clip`, deliberately, not `overflow-hidden`: the track inside is
             several viewports tall, and a hidden box that overflows is still a SCROLL
             container — any scrollIntoView() or focus() on something past the fold
             (a widget on a scrolled canvas, an input inside an embedded site) would
             scroll it, shunting the whole app up with no scrollbar to put it back.
             Clip makes that impossible; this element's position is transform-only. -->
        <main data-tour="canvas" class="relative min-w-0 flex-1 overflow-clip">
          <!-- Vertical track of workspaces; slides between them. Each workspace
               pane is itself a horizontal track of its screens. Keyed by session
               revision so account switches remount widget runtimes without reload. -->
          <div
            :key="workspaceSession"
            class="flex h-full w-full transition-transform duration-500 ease-out"
            :class="workspacesInHeader ? 'flex-row' : 'flex-col'"
            :style="workspacesInHeader
              ? { width: `${wsCount * 100}%`, transform: `translateX(-${activeWorkspaceIndex * (100 / wsCount)}%)` }
              : { height: `${wsCount * 100}%`, transform: `translateY(-${activeWorkspaceIndex * (100 / wsCount)}%)` }"
          >
            <section
              v-for="(ws, i) in workspaces"
              :key="ws.id"
              class="shrink-0"
              :class="[workspacesInHeader ? 'h-full' : 'w-full', workspaceDormant(i) ? 'screen-dormant' : undefined]"
              :style="workspacesInHeader ? { width: `${100 / wsCount}%` } : { height: `${100 / wsCount}%` }"
            >
              <WorkspacePane :workspace="ws" :active="ws.id === activeWorkspaceId" />
            </section>
          </div>
        </main>
      </div>

    </div>

    <!-- Side panels: one mount, repositioned for push vs overlay (no v-if swap). -->
    <UiPanelStack :overlay="overlayActive" />

    <!-- The fast-action toolbar's free-floating dock: rides the canvas perimeter
         (header / rail border / window floor / panels' border) at z-30, below the
         panels. Fixed-positioned off the viewport, so it lives here at the root. -->
    <HeaderToolbarDock />

    <!-- ⌘K / Ctrl+K: find any widget on any screen and go to it. -->
    <LibraryWidgetFinder />
    <CollabWidgetDataHost />

    <!-- The chrome's accent rule: rail + header — one path so the comet never
         hand-offs. Panels keep their own plain borders: the rule and its comet
         stop at the app column (docked, they carry on across the title bars). -->
    <UiChromeAccent />

    <!-- First-sign-in AI provider choice when a local key already exists. -->

    <!-- Post-signup tour — once per NEW account (the signup flows mark it). -->
    <AccountOnboardingTour />

    <!-- A tip toast's "Try": the same robot walks through that one tip. -->
    <TipsDemo />

    <!-- Asks an account that never chose a UI language to pick one, once. -->
    <AccountLanguagePrompt />

    <!-- Signup credit celebration — opens after the tour ends for a new account. -->
    <AccountSignupBonusModal />

    <!-- Release highlights — static toast, once per version (teleports to <body>). -->
    <ShellReleaseBanner />

    <!-- Post-Stripe-checkout return: celebrate the upgrade / top-up, refresh balance. -->
    <AccountBillingReturn />

  </div>

  <!-- The dialogs the canvas and its panels hand requests to (share, send
       privately, install, a listing page, seller terms): one list, shared with the
       panels' pages in the app shell. -->
  <ShellPanelHosts />

  <!-- Kwami's floating orb: the voice session's face while the Kwami tab isn't on
       screen (hands-free control opens and closes panels under the conversation).
       Gated on the leaf flag, so the voice stack loads only once a session starts. -->
  <LazyKwamiOrb v-if="kwamiVoiceLive && !kwamiTabVisible" />

</template>
