<script setup lang="ts">
// Settings → Performance: real-time consumption of the app and the dashboard —
// main-thread load, memory, network, and a per-widget breakdown fed by the same
// probes the widget Stats tab reads (Overview), plus — signed in — the fleet view
// over the account's deployed widget backends (Backends, Mission Control's heir).
//
// This was the top-level Monitor panel until 2026-11-02, when it folded into
// Settings to thin the header strip. Its Overview / Backends tabs came with it as a
// second row under Settings' own (the ReputationTab precedent inside Account).
//
// SettingsPanel mounts this only while it is open ON this tab (v-if, not the v-show
// its siblings use): Overview starts the app-level sampler on mount and Backends
// opens a Realtime channel, so neither may run behind a closed panel or another
// tab — PanelStack warms every panel at boot. The sampler's ring outlives a switch.
import { isMonitorTab, type MonitorTab } from '~/composables/ui-chrome/useMonitorPanel'

const { t } = useI18n({ useScope: 'global' })
const { monitorTab } = useMonitorPanel()
const auth = useAuth()

// Backends reads the account's own deployments: signed-out, the tab strip is hidden
// and the tab is the Overview — without forgetting a `?settings=backends` that
// arrived a beat before the session did.
const signedIn = computed(() => auth.isAuthenticated.value)
const activeTab = computed<MonitorTab>(() => (signedIn.value ? monitorTab.value : 'overview'))
const tabItems = computed(() => [
  { value: 'overview', label: t('monitor.tabs.overview'), icon: 'i-lucide-activity' },
  { value: 'backends', label: t('monitor.tabs.backends'), icon: 'i-lucide-server' }
])
function onTab(value: string | null) {
  monitorTab.value = value && isMonitorTab(value) ? value : 'overview'
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <UiPanelTabs
      v-if="signedIn"
      :model-value="activeTab"
      :items="tabItems"
      :flush="false"
      @update:model-value="onTab"
    />

    <!-- Each body is a full-height column of its own (one scroller of sections);
         this tab hands it the height and stays out. -->
    <div class="min-h-0 flex-1 overflow-hidden">
      <MonitorBackendsTab v-if="activeTab === 'backends'" class="h-full" />
      <MonitorBody v-else class="h-full" />
    </div>
  </div>
</template>
