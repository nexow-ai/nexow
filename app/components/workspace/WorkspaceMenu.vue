<script setup lang="ts">
// A compact list of workspaces for a popover/menu (used by the header logo on
// phones, where the vertical WorkspaceRail is hidden). Each row switches the active
// workspace; a trailing row adds one. Mirrors the rail's "+N" overflow list markup.
import type { Workspace } from '~/composables/widgets/useDashboards'

const emit = defineEmits<{ select: [] }>()

const { workspaces, activeWorkspaceId, setActiveWorkspace, addWorkspace } = useDashboards()
const { t } = useI18n({ useScope: 'global' })

function letter(ws: Workspace): string {
  return ws.icon || ws.name.trim().charAt(0).toUpperCase() || '?'
}

function activate(ws: Workspace) {
  setActiveWorkspace(ws.id)
  emit('select')
}

function onAdd() {
  addWorkspace()
  emit('select')
}
</script>

<template>
  <div class="flex max-h-80 w-56 flex-col overflow-y-auto p-1">
    <button
      v-for="ws in workspaces"
      :key="ws.id"
      type="button"
      class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
      :class="ws.id === activeWorkspaceId ? 'bg-elevated text-highlighted' : 'text-default hover:bg-elevated'"
      @click="activate(ws)"
    >
      <span class="flex size-6 shrink-0 items-center justify-center rounded border border-default text-[11px] font-semibold uppercase">
        <UiTabIcon :value="letter(ws)" />
      </span>
      <span class="flex-1 truncate">{{ ws.name }}</span>
    </button>

    <div class="my-1 h-px shrink-0 bg-border" aria-hidden="true" />

    <button
      type="button"
      class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted transition-colors hover:bg-elevated hover:text-default"
      @click="onAdd"
    >
      <span class="flex size-6 shrink-0 items-center justify-center rounded border border-dashed border-default">
        <UIcon name="i-lucide-plus" class="size-3.5" />
      </span>
      <span class="flex-1 truncate">{{ t('workspaces.add') }}</span>
    </button>
  </div>
</template>
