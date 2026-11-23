<script setup lang="ts">
// The app shell's navigation: one entry per panel, straight from usePanelButtons —
// the same list, order, names, icons, shortcuts and hidden set as the canvas header
// strip (HeaderPanels). Nothing here names a panel; a panel added to the catalogue
// with a page (PANEL_ACTIONS[].path) appears on its own.
//
// In the shell an entry is a PAGE, not a side panel: it links to the panel's path
// (/copilot, /settings…) and is the current page anywhere under it. A panel without
// a page (a user's custom panel) lives on the canvas only and is not listed here.
//
// `mode`: 'column' — the shell's left column, icon + name when wide and a rail of
// icons (named by their tooltips) when medium, by CSS alone — or 'list', the
// phone's menu and the canvas header's Pages menu, always named.
import type { PanelButton } from '~/composables/ui-chrome/usePanelButtons'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

const props = withDefaults(defineProps<{ mode?: 'column' | 'list' }>(), { mode: 'column' })
const emit = defineEmits<{ select: [] }>()

const route = useRoute()
const { panels } = usePanelButtons()
const { isPinned } = usePanels()
const { t } = useI18n({ useScope: 'global' })

const pathOf = (id: string) => PANEL_ACTIONS.find(a => a.id === id)?.path
const paged = computed(() => panels.value.filter(p => !!pathOf(p.id)))

// The corner entries (Account) sit at the foot of the column, as they hold the right
// end of the header strip.
const main = computed(() => paged.value.filter(p => !isPinned(p.id)))
const pinned = computed(() => paged.value.filter(p => isPinned(p.id)))

function isActive(p: PanelButton): boolean {
  const path = pathOf(p.id)
  return !!path && (route.path === path || route.path.startsWith(`${path}/`))
}

const column = computed(() => props.mode === 'column')
</script>

<template>
  <nav
    class="flex min-h-0 flex-1 flex-col gap-1"
    :class="column ? 'max-xl:items-center' : ''"
    :aria-label="t('header.pages')"
  >
    <template v-for="(group, gi) in [main, pinned]" :key="gi">
      <div v-if="gi === 1" class="flex-1" />
      <UTooltip
        v-for="p in group"
        :key="p.id"
        :text="p.label"
        :disabled="!column"
        :content="{ side: 'right' }"
      >
        <NuxtLink
          :to="pathOf(p.id)"
          :data-shell-nav="p.id"
          :aria-label="p.label"
          :aria-current="isActive(p) ? 'page' : undefined"
          class="shell-nav-item group relative flex shrink-0 items-center gap-3 rounded-lg text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
          :class="[
            column ? 'shell-nav-item--column size-10 justify-center xl:w-full xl:justify-start xl:px-3' : 'h-10 w-full px-3',
            isActive(p)
              ? 'shell-nav-item--active bg-primary/10 font-semibold text-primary'
              : 'font-medium text-muted hover:bg-elevated hover:text-highlighted'
          ]"
          @click="emit('select')"
        >
          <UAvatar
            v-if="p.avatar != null"
            :src="p.avatar || undefined"
            :alt="p.avatarAlt"
            size="2xs"
            class="shrink-0"
          />
          <UIcon v-else :name="p.icon" class="size-5 shrink-0" />
          <span class="min-w-0 flex-1 truncate text-left" :class="column ? 'hidden xl:inline' : ''">{{ p.label }}</span>
        </NuxtLink>
      </UTooltip>
    </template>
  </nav>
</template>

<style scoped>
/* The current page carries a bar on its leading edge as well as its tint, so it reads
   at a glance in the icon rail too, where the tint alone is a faint square. */
/* (Column mode only: the phone's menu list has no edge to hang it from.) */
.shell-nav-item--column.shell-nav-item--active::before {
  content: '';
  position: absolute;
  inset-block: 0.5rem;
  left: -0.5rem;
  width: 3px;
  border-radius: 9999px;
  background: var(--ui-primary);
}

@media (min-width: 80rem) {
  .shell-nav-item--column.shell-nav-item--active::before {
    left: -0.75rem;
  }
}
</style>
