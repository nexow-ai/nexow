<script setup lang="ts">
import type { Workspace } from '~/composables/widgets/useDashboards'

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
      v-for="d in workspace.dashboards"
      :key="d.id"
      class="h-full shrink-0"
      :style="{ width: `${100 / count}%` }"
    >
      <!-- `active` marks the visible screen; the canvas ANDs it with the pane's
           provided workspace-active flag to gate its widgets' live runtimes. -->
      <DashboardCanvas :dashboard="d" :active="d.id === activeScreenId" />
    </section>
  </div>
</template>
