<script setup lang="ts">
const { workspaces, activeWorkspaceIndex } = useDashboards()

const wsCount = computed(() => workspaces.value.length)
// Only the visible workspace mounts its widgets' live iframes; off-screen panes
// render placeholders (see useWidgetsActive / SCALABILITY_FINDINGS #13).
const activeWorkspaceId = computed(() => workspaces.value[activeWorkspaceIndex.value]?.id)

// Mount the appearance apply layer at boot so the saved theme is written to the
// managed <style> during setup (before first paint), avoiding a flash of the
// default theme on reload.
useAppearance()
useAppShortcuts()
</script>

<template>
  <NuxtPwaManifest />
  <UApp>
    <div class="flex h-full bg-default text-default">
      <!-- App column: header on top (full width), then [rail | canvas] below it.
           Shrinks when a side panel expands. `relative` anchors the header's
           top-edge reveal strip in auto-hide mode. -->
      <div class="relative flex min-w-0 flex-1 flex-col">
        <HeaderBar />

        <!-- Under-header row: the workspace rail sits below the header.
             `relative` anchors the rail's overlay + left-edge reveal strip in
             auto-hide mode. -->
        <div class="relative flex min-h-0 flex-1">
          <WorkspaceRail />

          <main class="relative min-w-0 flex-1 overflow-hidden">
            <!-- Vertical track of workspaces; slides between them. Each workspace
                 pane is itself a horizontal track of its screens. -->
            <div
              class="flex h-full w-full flex-col transition-transform duration-500 ease-out"
              :style="{
                height: `${wsCount * 100}%`,
                transform: `translateY(-${activeWorkspaceIndex * (100 / wsCount)}%)`
              }"
            >
              <section
                v-for="ws in workspaces"
                :key="ws.id"
                class="w-full shrink-0"
                :style="{ height: `${100 / wsCount}%` }"
              >
                <WorkspacePane :workspace="ws" :active="ws.id === activeWorkspaceId" />
              </section>
            </div>
          </main>
        </div>
      </div>

      <!-- In-flow side panels (push the app column, no overlay). -->
      <SidebarConnectorsPanel />
      <LibraryPanel />
      <SidebarAccountPanel />
      <SidebarCommunityPanel />
      <SettingsPanel />

      <!-- First-run welcome (teleports to <body>). -->
      <AccountWelcomeModal />
    </div>

    <!-- Host-side consent gate for broker actions requested by untrusted widget code
         (SCALABILITY_BACKLOG #6). Mounted once; renders in host chrome, not any iframe. -->
    <WidgetsOrderConfirmHost />
  </UApp>
</template>
