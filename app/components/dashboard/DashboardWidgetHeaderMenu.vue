<script setup lang="ts">
// Overflow menu for a widget (or group) header that is too narrow to keep the
// hover icon cluster. Same hamburger → X as the app header's panel strip.
// Long clusters (editor tabs, window chrome) fold into a flyout; the short
// everyday actions stay on the first panel.
export interface WidgetHeaderMenuItem {
  id: string
  icon: string
  label: string
  kbds?: string[]
  active?: boolean
  disabled?: boolean
  spinning?: boolean
  danger?: boolean
  onSelect: () => void
}

export interface WidgetHeaderMenuGroup {
  id: string
  label?: string
  icon?: string
  /** Fold the group's items behind a chevron row + flyout. */
  submenu?: boolean
  items: WidgetHeaderMenuItem[]
}

const props = defineProps<{
  groups: WidgetHeaderMenuGroup[]
  ariaLabel: string
  title?: string
  /** Highlight the trigger — editor open, a group-wide prompt, etc. */
  active?: boolean
}>()

const open = defineModel<boolean>('open', { default: false })

const visibleGroups = computed(() => props.groups.filter(g => g.items.length))
const submenuOpen = ref<string | null>(null)

watch(open, (isOpen) => {
  if (!isOpen) submenuOpen.value = null
})

function select(item: WidgetHeaderMenuItem) {
  if (item.disabled) return
  item.onSelect()
  open.value = false
}

function activeItem(group: WidgetHeaderMenuGroup) {
  return group.items.find(item => item.active)
}

function onSubmenuOpen(id: string, next: boolean) {
  submenuOpen.value = next ? id : (submenuOpen.value === id ? null : submenuOpen.value)
}

const rowClass = (item: WidgetHeaderMenuItem) => item.active
  ? 'border border-primary/50 bg-elevated text-highlighted'
  : item.danger
    ? 'border border-transparent text-default hover:bg-error/10 hover:text-error'
    : 'border border-transparent text-default hover:bg-elevated'
</script>

<template>
  <div class="flex">
    <UPopover
      v-model:open="open"
      :content="{ side: 'bottom', align: 'end', sideOffset: 6, collisionPadding: 8 }"
      :ui="{ content: 'w-56 p-0 overflow-hidden' }"
    >
      <UTooltip :text="ariaLabel" :disabled="open">
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="ariaLabel"
          :aria-expanded="open"
          :class="[
            open && !active ? 'bg-elevated' : '',
            active ? 'text-primary' : ''
          ]"
          @pointerdown.stop
        >
          <UiHamburgerIcon :open="open" />
        </UButton>
      </UTooltip>

      <template #content>
        <div class="flex flex-col" @pointerdown.stop>
          <div
            v-if="title"
            class="flex items-center gap-2 border-b border-default/70 px-2.5 py-2"
          >
            <UIcon name="i-lucide-panel-top" class="size-3.5 shrink-0 text-dimmed" />
            <span class="text-xs font-medium text-muted">{{ title }}</span>
          </div>

          <div class="flex flex-col p-1">
            <slot name="start" />

            <template v-for="(group, gi) in visibleGroups" :key="group.id">
              <div
                v-if="gi > 0 || $slots.start"
                class="my-1 h-px bg-default"
                role="separator"
              />

              <UPopover
                v-if="group.submenu"
                :open="submenuOpen === group.id"
                :content="{ side: 'right', align: 'start', sideOffset: 6, collisionPadding: 8 }"
                :ui="{ content: 'w-52 p-1' }"
                @update:open="onSubmenuOpen(group.id, $event)"
              >
                <button
                  type="button"
                  class="flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors"
                  :class="activeItem(group) || submenuOpen === group.id
                    ? 'border-primary/50 bg-elevated text-highlighted'
                    : 'border-transparent text-default hover:bg-elevated'"
                >
                  <UIcon :name="group.icon || 'i-lucide-ellipsis'" class="size-4 shrink-0" />
                  <span class="min-w-0 flex-1 truncate">{{ group.label || group.id }}</span>
                  <span
                    v-if="activeItem(group)"
                    class="max-w-20 truncate text-xs text-dimmed"
                  >{{ activeItem(group)?.label }}</span>
                  <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
                </button>

                <template #content>
                  <div class="flex flex-col" @pointerdown.stop>
                    <button
                      v-for="item in group.items"
                      :key="item.id"
                      type="button"
                      :disabled="item.disabled"
                      class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                      :class="rowClass(item)"
                      @click="select(item)"
                    >
                      <UIcon
                        :name="item.icon"
                        class="size-4 shrink-0"
                        :class="item.spinning ? 'header-menu-spin' : ''"
                      />
                      <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
                      <span v-if="item.kbds?.length" class="flex shrink-0 items-center gap-0.5">
                        <UKbd v-for="(key, ki) in item.kbds" :key="ki" :value="key" size="sm" />
                      </span>
                    </button>
                  </div>
                </template>
              </UPopover>

              <template v-else>
                <p
                  v-if="group.label"
                  class="px-2 pb-0.5 pt-1 text-[10px] font-medium uppercase tracking-wide text-dimmed"
                >{{ group.label }}</p>
                <button
                  v-for="item in group.items"
                  :key="item.id"
                  type="button"
                  :disabled="item.disabled"
                  class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  :class="rowClass(item)"
                  @click="select(item)"
                >
                  <UIcon
                    :name="item.icon"
                    class="size-4 shrink-0"
                    :class="item.spinning ? 'header-menu-spin' : ''"
                  />
                  <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
                  <span v-if="item.kbds?.length" class="flex shrink-0 items-center gap-0.5">
                    <UKbd v-for="(key, ki) in item.kbds" :key="ki" :value="key" size="sm" />
                  </span>
                </button>
              </template>

              <template v-if="group.id === 'editor' && $slots.capture">
                <div class="my-1 h-px bg-default" role="separator" />
                <slot name="capture" />
              </template>
            </template>

            <template v-if="!visibleGroups.some(g => g.id === 'editor') && $slots.capture">
              <div
                v-if="visibleGroups.length || $slots.start"
                class="my-1 h-px bg-default"
                role="separator"
              />
              <slot name="capture" />
            </template>

            <slot name="end" />
          </div>
        </div>
      </template>
    </UPopover>
  </div>
</template>

<style scoped>
.header-menu-spin {
  animation: header-menu-spin 0.6s cubic-bezier(0.4, 0, 0.2, 1);
}

@keyframes header-menu-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .header-menu-spin {
    animation: none;
  }
}
</style>
