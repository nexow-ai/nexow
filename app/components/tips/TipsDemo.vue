<script setup lang="ts">
// The tip toast's "Try": the onboarding robot walks the user through one tip on
// the real chrome — same spotlight, same stage hand as the tour, with the tip's
// own steps (~/tips/demos). Mounted once in AppWorkspace, beside the tour.
//
// Like the tour, it borrows the workspace: panels a step opens (and the tab it
// switches them to) are put back exactly as they were when the demo ends by ANY
// route — Got it, Esc, or unmount.

import { TIP_CATALOG } from '~/tips/catalog'
import { isLibraryTab } from '~/composables/library/useWidgetLibrary'
import { isSettingsTab } from '~/composables/settings/useSettings'
import { isConnectionsTab } from '~/connections/connectionCatalog'

const { t } = useI18n({ useScope: 'global' })
const demo = useTipDemo()
const { tipId, stepIndex, steps, step, active } = demo
const { answers, active: onboardingActive } = useOnboarding()
const stage = useOnboardingStage()
const { libraryTab, openLibraryTab } = useWidgetLibrary()
const { settingsTab } = useSettings()
const { connectionsTab } = useConnectionsPanel()

const accent = computed(() => answers.value.color)
const displayName = computed(() => answers.value.name || t('account.onboarding.terminal.friend'))
const icon = computed(() => TIP_CATALOG.find(tip => tip.id === tipId.value)?.icon ?? 'i-lucide-lightbulb')

/** The step in the shape the spotlight takes. */
const stop = computed(() => {
  const s = step.value
  if (!s) return null
  return { id: s.id, anchor: s.anchor, panel: s.panel, side: s.side, icon: icon.value }
})

// ---- tabs --------------------------------------------------------------------
// The stage only knows open/closed, so the tabs a step switches are remembered
// here — the FIRST value seen, so a two-step demo on one panel restores the
// user's tab, not the demo's own previous one.

let tabRestore: {
  library?: typeof libraryTab.value
  settings?: typeof settingsTab.value
  connectors?: typeof connectionsTab.value
} = {}

function showTab(panel: string | undefined, tab: string | undefined) {
  if (!tab) return
  if (panel === 'library' && isLibraryTab(tab)) {
    if (!('library' in tabRestore)) tabRestore.library = libraryTab.value
    // Through the request, not the bare ref: a panel mounting for the first time
    // re-applies the last request and would otherwise undo this.
    openLibraryTab(tab)
  }
  else if (panel === 'settings' && isSettingsTab(tab)) {
    if (!('settings' in tabRestore)) tabRestore.settings = settingsTab.value
    settingsTab.value = tab
  }
  else if (panel === 'connectors' && isConnectionsTab(tab)) {
    if (!('connectors' in tabRestore)) tabRestore.connectors = connectionsTab.value
    connectionsTab.value = tab
  }
}

function restoreTabs() {
  if (tabRestore.library) libraryTab.value = tabRestore.library
  if (tabRestore.settings) settingsTab.value = tabRestore.settings
  if (tabRestore.connectors) connectionsTab.value = tabRestore.connectors
  tabRestore = {}
}

// ---- drive the chrome -------------------------------------------------------

watch(active, (now, before) => {
  if (now && !before) stage.snapshot()
  if (before && !now) {
    stage.restore()
    restoreTabs()
  }
})

// Each step opens its panel (closing the rest, so nothing covers the spotlight).
watch(
  () => (active.value ? step.value : null),
  (s) => {
    if (!s) return
    stage.showOnly(s.panel)
    showTab(s.panel, s.tab)
  },
  { immediate: true }
)

// The tour owns the screen if it starts (a replay from Settings); never both.
watch(onboardingActive, (on) => { if (on) demo.close() })

onBeforeUnmount(() => {
  if (!active.value) return
  stage.restore()
  restoreTabs()
  demo.close()
})
</script>

<template>
  <AccountOnboardingSpotlight
    v-if="active && stop && tipId"
    :key="`${tipId}:${stepIndex}`"
    :stop="stop"
    :index="stepIndex"
    :total="steps.length"
    :name="displayName"
    :accent="accent"
    :title="t(`tips.items.${tipId}.title`)"
    :body="t(`tips.demos.${tipId}.${stop.id}`)"
    :finish-label="t('tips.demo.done')"
    @next="demo.next"
    @back="demo.back"
    @skip="demo.close"
  />
</template>
