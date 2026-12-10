<script setup lang="ts">
// A quiet offer to tidy a screen whose collapsed tiles are strewn about: one pill at
// the bottom of the screen, once per screen. "Arrange" runs the toolbar's own Arrange
// (one undo step, tiles docked along the top); the cross dismisses it for good on
// this screen. It never moves anything by itself.
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { tilesLookScattered } from '~/utils/dashboard/scatteredTiles'

const props = defineProps<{ dashboard: Dashboard; locked?: boolean }>()

const { t } = useI18n({ useScope: 'global' })
const { applyAutoLayout } = useDashboards()

const dismissed = usePersistedJsonState<string[]>(
  'nexow-tidy-suggestion-dismissed',
  () => [],
  (v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
)

const scattered = computed(() => {
  if (props.locked || props.dashboard.locked) return false
  const tiles = props.dashboard.widgets.filter((w) => w.tiled && !w.groupId && !w.floating && !w.hidden)
  return tilesLookScattered(tiles)
})
const visible = computed(() => scattered.value && !dismissed.value.includes(props.dashboard.id))

function arrange() {
  applyAutoLayout('auto', props.dashboard.id)
}

function dismiss() {
  dismissed.value = [...dismissed.value, props.dashboard.id].slice(-200)
}
</script>

<template>
  <Transition name="tidy">
    <div
      v-if="visible"
      class="pointer-events-auto absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-default bg-default/95 py-1 pl-3 pr-1 text-xs text-muted shadow-lg backdrop-blur"
      role="status"
      data-testid="tidy-suggestion"
    >
      <UIcon name="i-lucide-layout-grid" class="size-3.5 text-primary" />
      <span>{{ t('widget.tidy.hint') }}</span>
      <UButton
        :label="t('widget.tidy.action')"
        color="primary"
        variant="soft"
        size="xs"
        class="rounded-full"
        data-testid="tidy-suggestion-arrange"
        @click="arrange"
      />
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="rounded-full"
        :aria-label="t('widget.tidy.dismiss')"
        data-testid="tidy-suggestion-dismiss"
        @click="dismiss"
      />
    </div>
  </Transition>
</template>

<style scoped>
.tidy-enter-active,
.tidy-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.tidy-enter-from,
.tidy-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}

@media (prefers-reduced-motion: reduce) {
  .tidy-enter-active,
  .tidy-leave-active {
    transition: none;
  }
}
</style>
