<script setup lang="ts">
// A maximized panel's title, as a way to the other panels.
//
// Full screen covers the header strip that lists the panels, so going from Widgets to
// Community took three gestures (restore, open Community, maximize again). Here the
// title opens the list of panels; picking one opens it maximized in place of this one.
// The panel's own sections stay in its left column: this changes panel, that changes
// section — two levels, never three.
//
// Docked (not maximized), it renders the title as it always was.
const props = defineProps<{ panelId: string }>()
defineSlots<{ default: () => unknown }>()

const { t } = useI18n({ useScope: 'global' })
const { isPanelExpanded, expandPanel } = usePanelExpand()
const { panels } = usePanelButtons()

const expanded = computed(() => isPanelExpanded(props.panelId))

const items = computed(() => [panels.value.map((p) => ({
  label: p.label,
  icon: p.avatar != null ? undefined : p.icon,
  avatar: p.avatar != null ? { src: p.avatar || undefined, alt: p.avatarAlt } : undefined,
  kbds: p.kbds,
  ...(p.badge ? { suffix: p.badge } : {}),
  type: 'checkbox' as const,
  checked: p.id === props.panelId,
  onSelect: () => switchTo(p.id, p)
}))])

// The same for a panel opened any other way while this one fills the screen (its
// shortcut, the dock): it takes over the full screen instead of opening hidden behind.
watch(
  () => panels.value.filter((p) => p.isOpen()).map((p) => p.id),
  (open, before) => {
    if (!expanded.value || !before) return
    const opened = open.find((id) => !before.includes(id) && id !== props.panelId)
    if (opened) expandPanel(opened)
  }
)

function switchTo(id: string, p: { isOpen: () => boolean, toggle: () => void }) {
  if (id === props.panelId) return
  if (!p.isOpen()) p.toggle()
  expandPanel(id)
}
</script>

<template>
  <UDropdownMenu v-if="expanded" :items="items" :content="{ align: 'start' }" :ui="{ content: 'min-w-56' }">
    <button
      type="button"
      class="-mx-1 flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      :aria-label="t('header.panelSwitcher')"
      data-testid="panel-switcher"
    >
      <slot />
      <UIcon name="i-lucide-chevron-down" class="size-3.5 shrink-0 text-dimmed" />
    </button>
  </UDropdownMenu>
  <slot v-else />
</template>
