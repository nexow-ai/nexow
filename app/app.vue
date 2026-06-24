<script setup lang="ts">
const { dashboards, activeIndex } = useDashboards()

const count = computed(() => dashboards.value.length)

// Mount the appearance apply layer at boot so the saved theme is written to the
// managed <style> during setup (before first paint), avoiding a flash of the
// default theme on reload.
useAppearance()
useAppShortcuts()
</script>

<template>
  <UApp>
    <div class="flex h-full bg-default text-default">
      <!-- App column: header + canvas. Shrinks when the side panel expands. -->
      <div class="flex min-w-0 flex-1 flex-col">
        <HeaderAppHeader />

        <main class="relative flex-1 overflow-hidden">
          <!-- Horizontal track of screens; slides like OS workspaces. -->
          <div
            class="flex h-full transition-transform duration-500 ease-out"
            :style="{
              width: `${count * 100}%`,
              transform: `translateX(-${activeIndex * (100 / count)}%)`
            }"
          >
            <section
              v-for="d in dashboards"
              :key="d.id"
              class="h-full shrink-0"
              :style="{ width: `${100 / count}%` }"
            >
              <DashboardDashboardCanvas :dashboard="d" />
            </section>
          </div>
        </main>
      </div>

      <!-- In-flow side panels (push the app column, no overlay). -->
      <SidebarConnectorsPanel />
      <LibraryWidgetLibraryPanel />
      <SidebarAccountPanel />
      <SidebarCommunityPanel />
      <SettingsSettingsPanel />
    </div>
  </UApp>
</template>
