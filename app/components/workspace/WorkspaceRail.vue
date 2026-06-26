<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Workspace } from '~/composables/useDashboards'

// Compact icon rail under the header (its width matches the header height). Each
// workspace is a square showing its letter (full name on hover); the active one
// is highlighted. The + sits right after the last workspace. Adding or renaming
// opens a small popover next to the square to set the name + letter.
const {
  workspaces,
  activeWorkspaceId,
  setActiveWorkspace,
  addWorkspace,
  removeWorkspace,
  updateWorkspace
} = useDashboards()

const { railOpen } = useWorkspaceRail()
const { t } = useI18n()

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

function letter(ws: Workspace): string {
  return ws.icon || initial(ws.name)
}

function widgetCount(ws: Workspace): number {
  return ws.dashboards.reduce((n, d) => n + d.widgets.length, 0)
}

// ---- Inline naming popover (shared by add + rename) ------------------------
const editingId = ref<string | null>(null)
const editName = ref('')
const editIcon = ref('')
// Tracks whether the user has overridden the letter; until then it auto-follows
// the name's first letter.
const iconTouched = ref(false)

watch(editName, (n) => {
  if (!iconTouched.value) editIcon.value = initial(n)
})

function openEditor(ws: Workspace) {
  editingId.value = ws.id
  iconTouched.value = !!ws.icon
  editName.value = ws.name
  editIcon.value = ws.icon || initial(ws.name)
}

function onAdd() {
  const ws = addWorkspace()
  // Fresh workspace: empty name so typing auto-fills the letter; a blank save
  // keeps the default "Workspace N".
  editingId.value = ws.id
  iconTouched.value = false
  editName.value = ''
  editIcon.value = ''
}

function commitEdit() {
  const id = editingId.value
  if (!id) return
  const name = editName.value.trim()
  updateWorkspace(id, {
    name: name || undefined,
    icon: iconTouched.value ? editIcon.value : undefined
  })
  cancelEdit()
}

function cancelEdit() {
  editingId.value = null
  editName.value = ''
  editIcon.value = ''
  iconTouched.value = false
}

// ---- Remove (confirm only when it still holds widgets) ---------------------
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
      { label: t('workspaces.rename'), icon: 'i-lucide-pencil', onSelect: () => openEditor(ws) },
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
    class="h-full shrink-0 overflow-hidden bg-default transition-[width] duration-200 ease-out"
    :class="railOpen ? 'w-9 border-r border-default' : 'w-0'"
  >
    <div class="flex h-full w-9 flex-col">
      <div class="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto py-1.5">
      <UPopover
        v-for="ws in workspaces"
        :key="ws.id"
        :open="editingId === ws.id"
        :content="{ side: 'right', align: 'center' }"
        @update:open="(v: boolean) => { if (!v) cancelEdit() }"
      >
        <template #anchor>
          <UTooltip :text="ws.name" :content="{ side: 'right' }" :disabled="editingId === ws.id">
            <button
              type="button"
              class="flex size-8 shrink-0 items-center justify-center rounded-md border text-xs font-semibold uppercase transition-colors"
              :class="ws.id === activeWorkspaceId
                ? 'border-primary/50 bg-primary/10 text-highlighted'
                : 'border-transparent text-muted hover:bg-elevated hover:text-default'"
              :aria-label="ws.name"
              @click="setActiveWorkspace(ws.id)"
              @contextmenu.prevent.stop="onContextMenu($event, ws)"
            >
              {{ letter(ws) }}
            </button>
          </UTooltip>
        </template>

        <template #content>
          <div class="flex items-center gap-1.5 p-1.5">
            <input
              v-model="editIcon"
              maxlength="2"
              :aria-label="$t('workspaces.iconLabel')"
              class="size-8 shrink-0 rounded-md border border-default bg-default text-center text-sm font-semibold uppercase outline-none focus:border-primary"
              @input="iconTouched = true"
            >
            <UInput
              v-model="editName"
              autofocus
              size="sm"
              :placeholder="$t('workspaces.namePlaceholder')"
              @keydown.enter="commitEdit"
              @keydown.escape="cancelEdit"
            />
            <UButton
              icon="i-lucide-check"
              color="primary"
              size="sm"
              square
              :aria-label="$t('workspaces.renameConfirm')"
              @click="commitEdit"
            />
          </div>
        </template>
      </UPopover>

      <!-- Add button, right after the last workspace. -->
      <UTooltip :text="$t('workspaces.add')" :content="{ side: 'right' }">
        <button
          type="button"
          class="flex size-8 shrink-0 items-center justify-center rounded-md border border-dashed border-default text-muted transition-colors hover:bg-elevated hover:text-default"
          :aria-label="$t('workspaces.add')"
          @click="onAdd"
        >
          <UIcon name="i-lucide-plus" class="size-4" />
        </button>
      </UTooltip>
      </div>
    </div>

    <UiWidgetContextMenu :open="menuOpen" :x="x" :y="y" :items="menuItems" @close="close" />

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
