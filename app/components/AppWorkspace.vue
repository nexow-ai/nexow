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

// "Send privately" (0156): one dialog for every widget box, mounted below.
const { target: sendPrivatelyTarget } = sendPrivatelyState()
const { target: widgetInstallTarget } = useWidgetInstall()
const { copilotOpen, copilotTab } = useCopilotPanel()
const kwamiTabVisible = computed(() => copilotOpen.value && copilotTab.value === 'kwami')
// "Hey Kwami" re-arms on every visit where the user turned it on (and the mic is granted).
useKwamiWakeWord()

// Layout reads only. The coordinator's global watches are wired at the app root
// (app.vue) — this page unmounts on navigation/account switches, so it must NOT be the
// scope that owns them. `overlayActive` drives whether open panels push or float over the
// dashboard (see the wrapper below).
const { overlayActive, openPanelsWidth, isPhone } = usePanelBehavior()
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
  <div class="relative flex h-full overflow-x-hidden bg-default text-default">
    <!-- App column: header on top, then [rail | canvas] below it. In overlay
         mode the side panels float inside that row, so the header keeps full
         width; in push mode they're root-level siblings of this column (below),
         so opening one shrinks the column — header and canvas together (the
         pre-overlay behavior). `relative` anchors the header's top-edge reveal
         strip in auto-hide mode. -->
    <div
      class="chrome-app-column relative flex min-w-0 flex-1 flex-col transition-[margin] duration-200 ease-out"
      :style="overlayActive ? { marginRight: `${overlayMargin}px` } : undefined"
    >
      <HeaderBar />

      <!-- Under-header row: the workspace rail sits below the header.
           `relative` anchors the rail's overlay + left-edge reveal strip in
           auto-hide mode. On phones the rail is dropped entirely — workspaces are
           reached from the header logo's popover instead (see HeaderBar). -->
      <div class="relative flex min-h-0 flex-1">
        <WorkspaceRail v-if="!isPhone" />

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
            class="flex h-full w-full flex-col transition-transform duration-500 ease-out"
            :style="{
              height: `${wsCount * 100}%`,
              transform: `translateY(-${activeWorkspaceIndex * (100 / wsCount)}%)`
            }"
          >
            <section
              v-for="(ws, i) in workspaces"
              :key="ws.id"
              class="w-full shrink-0"
              :class="workspaceDormant(i) ? 'screen-dormant' : undefined"
              :style="{ height: `${100 / wsCount}%` }"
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

    <!-- A widget's phone home screen widget, previewed (widget menu → Share). -->
    <NativeHomeWidgetModal />
    <!-- ⌘K / Ctrl+K: find any widget on any screen and go to it. -->
    <LibraryWidgetFinder />
    <CollabWidgetDataHost />

    <!-- The chrome's accent rule: rail + header — one path so the comet never
         hand-offs. Panels keep their own plain borders: the rule and its comet
         stop at the app column (docked, they carry on across the title bars). -->
    <UiChromeAccent />

    <!-- First-sign-in AI provider choice when a local key already exists. -->
    <SettingsAiProviderChoiceModal />

    <!-- Post-signup tour — once per NEW account (the signup flows mark it). -->
    <AccountOnboardingTour />

    <!-- A tip toast's "Try": the same robot walks through that one tip. -->
    <TipsDemo />

    <!-- Asks an account that never chose a UI language to pick one, once. -->
    <AccountLanguagePrompt />

    <!-- Signup credit celebration — opens after the tour ends for a new account. -->
    <AccountSignupBonusModal />

    <!-- Release highlights — static toast, once per version (teleports to <body>). -->
    <UiReleaseBanner />

    <!-- Post-Stripe-checkout return: celebrate the upgrade / top-up, refresh balance. -->
    <AccountBillingReturn />

  </div>

  <!-- The share dialog for things that live on the canvas rather than in a panel:
       a widget box, a screen tab, a workspace square. Mounted once — those surfaces
       are transient and numerous, so they hand a request to this host instead of
       each carrying a modal. -->
  <MarketplaceShareHost />

  <!-- "Send privately": a widget to one person, as a DM — same hoisting as the
       share host. Lazy and gated on a request, so its chunk loads on first use. -->
  <LazyShareSendWidgetPrivatelyModal v-if="sendPrivatelyTarget" />

  <!-- "Install as app": same hoisting, and the same reason its chunk waits for first use. -->
  <LazyWidgetsInstallSheet v-if="widgetInstallTarget" />

  <!-- Kwami's floating orb: the voice session's face while the Kwami tab isn't on
       screen (hands-free control opens and closes panels under the conversation).
       Gated on the leaf flag, so the voice stack loads only once a session starts. -->
  <LazyKwamiOrb v-if="kwamiVoiceLive && !kwamiTabVisible" />

  <!-- One listing as its own page (`/?market=<asset-id>`). Mounted at the root,
       not inside the Marketplace panel: the link has to open over whatever you
       were doing — including a closed panel, and a signed-out visit. -->
  <MarketplaceAssetPage />

  <!-- The seller terms, signed once with the wallet that will be paid. Also at the
       root: several surfaces open it, and it has to outlive the dialog that did
       (a wallet popup takes as long as it takes). -->
  <MarketplaceSellerSetupModal />
</template>
