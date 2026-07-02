<script setup lang="ts">
// Bottom-right confirmation toast shown during a multi-select gesture (shift-click,
// "Group with…" or "Join with…"). Sits above the canvas selection shield so its
// buttons stay clickable. Owns the "wrap the selection in a container" action;
// the selection state itself is the shared useWidgetSelection store.
import { useDashboards } from '~/composables/widgets/useDashboards'

const props = defineProps<{ dashboardId: string, locked?: boolean }>()

const selection = useWidgetSelection()
const { createGroup } = useDashboards()

/** Wrap the current multi-selection in a new container, then clear it. A 'group'
 *  selection freezes the layout; a 'join' selection builds a tabs Join. */
function createGroupFromSelection() {
  if (!selection.isMulti.value) return
  const layout = selection.mode.value === 'join' ? 'tabs' : 'group'
  createGroup([...selection.selectedIds.value], props.dashboardId, layout)
  selection.clear()
}
</script>

<template>
  <div
    v-if="selection.active.value && !locked"
    class="absolute bottom-4 right-4 z-[60] flex items-center gap-3 rounded-xl border border-default bg-elevated/95 px-3 py-2 shadow-lg backdrop-blur-sm"
  >
    <span class="text-sm text-highlighted">
      {{ $t('widget.selectedCount', { count: selection.selectedIds.value.length }) }}
    </span>
    <div class="flex items-center gap-1.5">
      <UButton size="xs" color="neutral" variant="ghost" :label="$t('widget.cancel')" @click="selection.clear()" />
      <UButton
        size="xs"
        color="primary"
        variant="solid"
        :icon="selection.mode.value === 'join' ? 'i-lucide-columns-3' : 'i-lucide-group'"
        :label="selection.mode.value === 'join' ? $t('widget.createJoin') : $t('widget.createGroup')"
        :disabled="!selection.isMulti.value"
        @click="createGroupFromSelection"
      />
    </div>
  </div>
</template>
