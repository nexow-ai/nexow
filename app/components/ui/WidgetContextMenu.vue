<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'

const props = defineProps<{
  open: MaybeRefOrGetter<boolean>
  x: MaybeRefOrGetter<number>
  y: MaybeRefOrGetter<number>
  items: ContextMenuItem[][]
}>()

const emit = defineEmits<{
  close: []
}>()

// Unwrap in case a parent passes refs nested inside a plain object (Vue only
// auto-unwraps refs at the template root, not e.g. menu.open on a composable).
const isOpen = computed(() => !!toValue(props.open))
const menuX = computed(() => toValue(props.x))
const menuY = computed(() => toValue(props.y))

const groups = computed(() => props.items.filter((group) => group.length))

function runItem(item: ContextMenuItem) {
  if (item.disabled) return
  item.onSelect?.(new Event('select'))
  // Checkbox items are toggles: keep the menu open so several can be flipped in
  // one go — it dismisses only on an outside click. Items flagged `keepOpen` (the
  // zoom +/- steppers) behave the same so they can be clicked repeatedly. Every
  // other item closes.
  if (item.type !== 'checkbox' && !(item as { keepOpen?: boolean }).keepOpen) emit('close')
}

function onMenuKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}

watch(
  () => isOpen.value,
  (open) => {
    if (open) window.addEventListener('keydown', onMenuKey)
    else window.removeEventListener('keydown', onMenuKey)
  }
)

onBeforeUnmount(() => window.removeEventListener('keydown', onMenuKey))
</script>

<template>
  <!-- Teleported + fixed so it escapes overflow clipping. Full-screen backdrop
       closes on any pointerdown (including clicks on other widgets above the
       canvas menu layer). Styling mirrors UContextMenu theme tokens. -->
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="fixed inset-0 z-[100]"
      @pointerdown="emit('close')"
      @contextmenu.prevent="emit('close')"
    >
      <div
        class="absolute min-w-44 overflow-hidden rounded-md bg-default shadow-lg ring ring-default flex flex-col"
        :style="{ left: `${menuX}px`, top: `${menuY}px` }"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <div class="relative flex flex-col divide-y divide-default">
          <div v-for="(group, groupIndex) in groups" :key="groupIndex" class="isolate p-1">
            <template v-for="(item, index) in group" :key="`${groupIndex}-${index}`">
              <div
                v-if="item.type === 'separator'"
                class="-mx-1 my-1 h-px bg-border"
              />
              <button
                v-else
                type="button"
                class="group relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors before:absolute before:inset-px before:-z-10 before:rounded-md disabled:cursor-not-allowed disabled:opacity-75"
                :class="
                  item.color === 'error'
                    ? 'text-error hover:before:bg-error/10'
                    : 'text-highlighted hover:before:bg-elevated/50'
                "
                :disabled="item.disabled"
                @click="runItem(item)"
              >
                <UIcon
                  v-if="item.icon"
                  :name="item.icon"
                  class="size-4 shrink-0"
                  :class="item.color === 'error' ? 'text-error' : 'text-dimmed'"
                />
                {{ item.label }}
                <span v-if="(item as any).kbds?.length" class="ml-auto flex items-center gap-0.5 pl-3">
                  <UKbd v-for="(key, ki) in (item as any).kbds" :key="ki" :value="key" size="sm" />
                </span>
                <!-- Checkbox items show a trailing tick; the reserved space keeps
                     checked and unchecked rows aligned. -->
                <UIcon
                  v-if="item.type === 'checkbox'"
                  name="i-lucide-check"
                  class="ml-auto size-4 shrink-0 transition-opacity"
                  :class="item.checked ? 'text-primary opacity-100' : 'opacity-0'"
                />
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
