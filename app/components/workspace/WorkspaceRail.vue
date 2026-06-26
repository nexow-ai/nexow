<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Workspace } from '~/composables/useDashboards'

// Compact icon rail on the far left. Each workspace is a square showing its
// initial (full name on hover); active one is highlighted. Right-click to
// rename or remove; the + at the bottom adds a new workspace.
const {
  workspaces,
  activeWorkspaceId,
  setActiveWorkspace,
  addWorkspace,
  removeWorkspace,
  renameWorkspace
} = useDashboards()

const { t } = useI18n()

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

function widgetCount(ws: Workspace): number {
  return ws.dashboards.reduce((n, d) => n + d.widgets.length, 0)
}

// ---- Rename (modal prompt; the rail only shows an initial, so inline editing
// would hide the full name) ----
const renaming = ref<Workspace | null>(null)
const renameValue = ref('')

function startRename(ws: Workspace) {
  renaming.value = ws
  renameValue.value = ws.name
}

function commitRename() {
  if (renaming.value) renameWorkspace(renaming.value.id, renameValue.value)
  renaming.value = null
}

// ---- Remove (confirm only when it still holds widgets) ----
const pendingRemove = ref<Workspace | null>(null)

function requestRemove(ws: Workspace) {
  if (widgetCount(ws) > 0) pendingRemove.value = ws
  else removeWorkspace(ws.id)
}

function confirmRemove() {
  if (pendingRemove.value) removeWorkspace(pendingRemove.value.id)
}

// ---- Right-click context menu (shared single-overlay system, like the tabs) ----
const { openKey, x, y, show, close } = useOverlayContextMenu()

const openWsId = computed(() => {
  const key = openKey.value
  return key?.startsWith('ws:') ? key.slice(3) : null
})

const menuOpen = computed(() => openWsId.value !== null)

const menuItems = computed<ContextMenuItem[][]>(() => {
  const id = openWsId.value
  if (!id) return []
  const ws = workspaces.value.find((w) => w.id === id)
  if (!ws) return []
  return [
    [
      {
        label: t('workspaces.rename'),
        icon: 'i-lucide-pencil',
        onSelect: () => startRename(ws)
      },
      {
        label: t('workspaces.remove'),
        icon: 'i-lucide-trash-2',
        disabled: workspaces.value.length <= 1,
        onSelect: () => requestRemove(ws)
      }
    ]
  ]
})

function onContextMenu(e: MouseEvent, ws: Workspace) {
  show(`ws:${ws.id}`, e.clientX, e.clientY)
}
</script>

<template>
  <aside
    class="flex h-full w-14 shrink-0 flex-col items-center gap-2 border-r border-default bg-default py-2"
  >
    <div class="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto">
      <UTooltip
        v-for="ws in workspaces"
        :key="ws.id"
        :text="ws.name"
        :content="{ side: 'right' }"
      >
        <button
          type="button"
          class="flex size-9 shrink-0 items-center justify-center rounded-lg border text-sm font-semibold transition-colors"
          :class="ws.id === activeWorkspaceId
            ? 'border-primary/50 bg-primary/10 text-highlighted'
            : 'border-transparent text-muted hover:bg-elevated hover:text-default'"
          :aria-label="ws.name"
          @click="setActiveWorkspace(ws.id)"
          @contextmenu.prevent.stop="onContextMenu($event, ws)"
        >
          {{ initial(ws.name) }}
        </button>
      </UTooltip>
    </div>

    <UTooltip :text="$t('workspaces.add')" :content="{ side: 'right' }">
      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="ghost"
        size="sm"
        square
        class="shrink-0"
        :aria-label="$t('workspaces.add')"
        @click="addWorkspace()"
      />
    </UTooltip>

    <UiWidgetContextMenu :open="menuOpen" :x="x" :y="y" :items="menuItems" @close="close" />

    <!-- Rename prompt -->
    <UModal
      :open="!!renaming"
      :title="$t('workspaces.renameTitle')"
      @update:open="(v: boolean) => { if (!v) renaming = null }"
    >
      <template #body>
        <UInput
          v-model="renameValue"
          autofocus
          class="w-full"
          @keydown.enter="commitRename"
          @keydown.escape="renaming = null"
        />
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="$t('workspaces.cancel')"
            color="neutral"
            variant="soft"
            @click="renaming = null"
          />
          <UButton :label="$t('workspaces.renameConfirm')" color="primary" @click="commitRename" />
        </div>
      </template>
    </UModal>

    <!-- Confirm before removing a workspace that still holds widgets. -->
    <UiConfirmModal
      :open="!!pendingRemove"
      :title="$t('workspaces.removeTitle')"
      :description="pendingRemove
        ? $t('workspaces.removeDescription', { name: pendingRemove.name, count: widgetCount(pendingRemove) })
        : ''"
      :confirm-label="$t('workspaces.removeConfirm')"
      @update:open="(v) => { if (!v) pendingRemove = null }"
      @confirm="confirmRemove"
    />
  </aside>
</template>
