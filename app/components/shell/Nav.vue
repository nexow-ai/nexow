<script setup lang="ts">
// The app shell's navigation: one entry per panel, straight from usePanelButtons —
// the same list, order, names, icons, shortcuts and hidden set as the canvas header
// strip (HeaderPanels). Nothing here names a panel; a panel added to the catalogue
// appears on its own.
//
// Two things differ from the canvas, and only because of where this is:
//   - Community is a page here, not a panel: the entry links to the public Community
//     page and is the current page anywhere under it (the feed included).
//   - Signed out there is no account to open a panel for, so an entry opens the
//     sign-in dialog instead.
//
// `mode`: 'column' — the shell's left column, which is icon + name when wide and a
// rail of icons (named by their tooltips) when medium, by CSS alone — or 'list', the
// phone's menu, always named.
import type { PanelButton } from '~/composables/ui-chrome/usePanelButtons'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { preloadPanelChunk } from '~/composables/ui-chrome/panelChunks'

const props = withDefaults(defineProps<{ mode?: 'column' | 'list' }>(), { mode: 'column' })
const emit = defineEmits<{ select: [] }>()

/** Where the Community entry leads on the full-page views. */
const COMMUNITY_PATH = '/community'

const route = useRoute()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { panels } = usePanelButtons()
const { isPinned } = usePanels()
const { t } = useI18n({ useScope: 'global' })

// The corner entries (Account) sit at the foot of the column, as they hold the right
// end of the header strip.
const main = computed(() => panels.value.filter(p => !isPinned(p.id)))
const pinned = computed(() => panels.value.filter(p => isPinned(p.id)))

const isCommunity = (p: PanelButton) => p.id === 'community'
const onCommunity = computed(() => route.path.startsWith('/community'))
const isStatic = (id: string) => PANEL_ACTIONS.some(a => a.id === id)

function isActive(p: PanelButton): boolean {
  return isCommunity(p) ? onCommunity.value : p.isOpen()
}

function warm(p: PanelButton) {
  if (!isCommunity(p) && auth.isAuthenticated.value && isStatic(p.id)) preloadPanelChunk(p.id)
}

function onSelect(p: PanelButton) {
  emit('select')
  if (isCommunity(p)) {
    if (route.path !== COMMUNITY_PATH) void navigateTo(COMMUNITY_PATH)
    return
  }
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  p.toggle()
}

const column = computed(() => props.mode === 'column')
</script>

<template>
  <nav
    class="flex min-h-0 flex-1 flex-col gap-1"
    :class="column ? 'max-xl:items-center' : ''"
    :aria-label="t('header.panels')"
  >
    <template v-for="(group, gi) in [main, pinned]" :key="gi">
      <div v-if="gi === 1" class="flex-1" />
      <UTooltip
        v-for="p in group"
        :key="p.id"
        :text="p.label"
        :kbds="isCommunity(p) ? [] : p.kbds"
        :disabled="!column"
        :content="{ side: 'right' }"
      >
        <component
          :is="isCommunity(p) ? 'a' : 'button'"
          :href="isCommunity(p) ? COMMUNITY_PATH : undefined"
          :type="isCommunity(p) ? undefined : 'button'"
          :data-shell-nav="p.id"
          :aria-label="p.label"
          :aria-current="isCommunity(p) && isActive(p) ? 'page' : undefined"
          :aria-pressed="isCommunity(p) ? undefined : isActive(p)"
          class="group flex shrink-0 items-center gap-3 rounded-lg text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
          :class="[
            column ? 'size-10 justify-center xl:w-full xl:justify-start xl:px-3' : 'h-10 w-full px-3',
            isActive(p)
              ? 'bg-primary/10 text-primary'
              : 'text-muted hover:bg-elevated hover:text-highlighted'
          ]"
          @click.prevent="onSelect(p)"
          @pointerenter="warm(p)"
          @focus="warm(p)"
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
        </component>
      </UTooltip>
    </template>
  </nav>
</template>
