<script setup lang="ts">
// Community search in a popover anchored to the panel's tab row. The expanded
// sheet promotes this to a real tab (CommunitySearchPanel) — this wrapper is
// the collapsed-panel trigger only.
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const panel = ref<{ showPeople: () => void } | null>(null)

function showPeople() {
  panel.value?.showPeople()
}

defineExpose({ showPeople })
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: 'bottom', align: 'end', sideOffset: 8 }">
    <UButton
      icon="i-lucide-search"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      :aria-label="t('community.search.button')"
      :class="open ? 'bg-elevated text-highlighted' : ''"
    />

    <template #content>
      <div class="w-80 max-w-[calc(100vw-2rem)] p-1.5">
        <CommunitySearchPanel
          ref="panel"
          compact
          :active="open"
          @close="open = false"
        />
      </div>
    </template>
  </UPopover>
</template>
