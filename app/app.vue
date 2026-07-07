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

// Mount the panel-behavior coordinator so the single-panel switcher watch is
// always live; `panelOverlay` drives whether open panels push or float over the
// dashboard (see the wrapper below).
const { panelOverlay } = usePanelBehavior()
</script>

<template>
  <NuxtPwaManifest />
  <UApp>
    <div class="flex h-full bg-default text-default">
      <!-- App column: header on top (full width), then [rail | canvas | panels]
           below it. Side panels live in that row (not here), so the header keeps
           full width even when a panel is open. `relative` anchors the header's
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

          <!-- Side panels, anchored to the canvas row so the header + rail stay
               fully visible even in overlay mode. `contents` (default) keeps each
               panel an in-flow flex sibling of <main> that shrinks the canvas.
               Overlay mode makes the wrapper an absolute flex row pinned right,
               floating over the canvas (below the header) without reflowing it. -->
          <div :class="panelOverlay ? 'absolute inset-y-0 right-0 z-40 flex' : 'contents'">
            <SidebarConnectorsPanel />
            <LibraryPanel />
            <BotsPanel />
            <SidebarAccountPanel />
            <SidebarCommunityPanel />
            <SettingsPanel />
          </div>
        </div>
      </div>

      <!-- First-run welcome (teleports to <body>). -->
      <AccountWelcomeModal />
    </div>

    <!-- Host-side consent gate for broker actions requested by untrusted widget code
         (SCALABILITY_BACKLOG #6). Mounted once; renders in host chrome, not any iframe. -->
    <WidgetsOrderConfirmHost />
  </UApp>
</template>
