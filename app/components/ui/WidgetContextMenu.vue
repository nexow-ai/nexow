<script setup lang="ts">
// WidgetContextMenu — the right-click action menu for a WidgetBox, extracted
// verbatim from WidgetBox.vue. Rendered in a teleported, fixed-position overlay so
// the widget's `overflow-hidden` can't clip it and it's positioned in viewport
// coordinates. The host computes the (clamped) x/y and the action list; this just
// renders the overlay and owns the Escape-to-close key handling.

// A single entry in the menu. `run` performs the action; the menu auto-closes
// after invoking it.
export interface MenuItem {
  key: string
  label: string
  icon: string
  danger?: boolean
  separated?: boolean
  run: () => void
}

const props = defineProps<{
  open: boolean
  x: number
  y: number
  items: MenuItem[]
}>()

const emit = defineEmits<{
  close: []
}>()

function runItem(item: MenuItem) {
  item.run()
  emit('close')
}

function onMenuKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (open) window.addEventListener('keydown', onMenuKey)
    else window.removeEventListener('keydown', onMenuKey)
  }
)

onBeforeUnmount(() => window.removeEventListener('keydown', onMenuKey))
</script>

<template>
  <!-- Right-click context menu. Teleported + fixed so it escapes overflow
       clipping and is positioned in viewport coordinates. -->
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-[100]"
      @pointerdown="emit('close')"
      @contextmenu.prevent="emit('close')"
    >
      <div
        class="absolute min-w-44 rounded-lg border border-default bg-elevated p-1 shadow-lg backdrop-blur-sm"
        :style="{ left: `${x}px`, top: `${y}px` }"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <template v-for="item in items" :key="item.key">
          <div v-if="item.separated" class="my-1 border-t border-default/60" />
          <button
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
            :class="item.danger ? 'text-error hover:bg-error/10' : 'text-highlighted hover:bg-default/60'"
            @click="runItem(item)"
          >
            <UIcon :name="item.icon" class="size-4" :class="item.danger ? 'text-error' : 'text-muted'" />
            {{ item.label }}
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>
