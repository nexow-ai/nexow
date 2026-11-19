<script setup lang="ts">
// The app shell of the full-page views (the community feed, a public profile): two
// fixed outer columns around one scrolling column — navigation on the left, the
// page in the middle, its context on the right.
//
//   ┌────────────┬──────────────────────────┬─────────────┐
//   │ brand      │                          │             │
//   │ nav        │  default slot            │ #aside      │
//   │ (ShellNav) │  (owns its own scroll)   │ (context)   │
//   │ account    │                          │             │
//   └────────────┴──────────────────────────┴─────────────┘
//
// The navigation is the canvas's panel strip, not a second menu: ShellNav reads the
// same catalogue (usePanelButtons), and the panels it opens are the canvas's own
// components in the canvas's own stack (UiPanelStack) — docked beside the page, or
// floating over it when the user set panels to overlay. A docked panel takes the
// context column's place rather than squeezing the page between two side columns.
//
// A component, not a Nuxt layout: each page hands the shell a context column whose
// content depends on page state (the open post, the feed's tags), and a layout has
// no typed way to receive that. The page stays the owner of its state.
//
// Breakpoints are CSS, never `isPhone`: the profile page is server-rendered, and a
// structure that depends on a client-only media query would not hydrate.
//   ≥ xl   three columns, named navigation
//   md–xl  icon rail, no context column (its content is repeated in the page)
//   < md   a top bar; the navigation is a menu
const props = defineProps<{
  /** The page's name: the phone bar's title, and its <h1> everywhere. */
  title: string
  /** The context column holds something the reader asked for (an open post), not
   *  just suggestions: keep it at every width above the phone's, and beside a
   *  docked panel. */
  asidePinned?: boolean
}>()
defineSlots<{
  default: () => unknown
  /** The right-hand context column (≥ xl and no docked panel, unless pinned). */
  aside?: () => unknown
}>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { bootState } = useAppBoot()
const { overlayActive, openPanelsWidth } = usePanelBehavior()

// Panels are account surfaces: they mount once the account has booted, exactly the
// condition the canvas mounts under (pages/index.vue). The stack is a lazy chunk
// here: a signed-out visitor — every crawler, every shared link — never fetches it.
const panelsReady = computed(() => bootState.value === 'ready')
// A docked panel stands where the context column was.
const panelDocked = computed(() => panelsReady.value && !overlayActive.value && openPanelsWidth.value > 0)

// The panel shortcuts (Shift+I for Copilot, …) work here as on the canvas; the
// canvas-only ones (add a widget, switch screen) do not exist on these pages.
useAppShortcuts({ panelsOnly: true })

const menuOpen = ref(false)
</script>

<template>
  <div class="relative flex h-dvh overflow-x-hidden bg-default text-default" data-shell="frame">
    <!-- Navigation column. Wide: icon + name. Medium: icons. -->
    <aside
      class="hidden w-14 shrink-0 flex-col gap-2 border-r border-default bg-default/60 px-2 py-3 md:flex xl:w-56 xl:px-3"
      data-shell="nav"
    >
      <NuxtLink
        to="/"
        class="flex h-10 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-highlighted outline-none transition-colors hover:bg-elevated focus-visible:ring-2 focus-visible:ring-primary max-xl:justify-center max-xl:px-0"
        :aria-label="t('community.publicPage.dashboard')"
      >
        <UiNexowMarkIcon size="md" class="shrink-0" />
        <span class="hidden truncate text-sm font-semibold xl:inline">{{ t('community.publicPage.dashboard') }}</span>
      </NuxtLink>

      <!-- The entries depend on this browser's saved order and hidden set, and on
           the session: client-only, behind a placeholder of the same footprint. -->
      <ClientOnly>
        <ShellNav />
        <template #fallback>
          <div class="flex flex-1 flex-col gap-1 max-xl:items-center" aria-hidden="true">
            <div v-for="i in 6" :key="i" class="h-10 w-10 rounded-lg bg-elevated/40 xl:w-full" />
          </div>
        </template>
      </ClientOnly>

      <ClientOnly>
        <UButton
          v-if="!auth.isAuthenticated.value"
          icon="i-lucide-user-plus"
          color="primary"
          variant="solid"
          size="sm"
          class="shrink-0 justify-center max-xl:size-10 max-xl:px-0"
          :aria-label="t('account.profile.signUp')"
          @click="openAuth('email')"
        >
          <span class="hidden xl:inline">{{ t('account.profile.signUp') }}</span>
        </UButton>
      </ClientOnly>
    </aside>

    <!-- The page. On a phone it sits under a top bar that carries the navigation. -->
    <main class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-12 shrink-0 items-center gap-2 border-b border-default bg-default/95 px-2 md:hidden">
        <UButton
          to="/"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="t('community.publicPage.dashboard')"
        >
          <UiNexowMarkIcon size="md" />
        </UButton>
        <p class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted" aria-hidden="true">{{ props.title }}</p>
        <ClientOnly>
          <UButton
            v-if="!auth.isAuthenticated.value"
            icon="i-lucide-user-plus"
            color="primary"
            variant="solid"
            size="xs"
            @click="openAuth('email')"
          >
            {{ t('account.profile.signUp') }}
          </UButton>
          <UPopover v-model:open="menuOpen" :content="{ side: 'bottom', align: 'end' }">
            <UButton
              icon="i-lucide-menu"
              color="neutral"
              variant="ghost"
              size="sm"
              square
              :aria-label="t('header.panels')"
            />
            <template #content>
              <div class="flex w-56 flex-col p-1.5">
                <ShellNav mode="list" @select="menuOpen = false" />
              </div>
            </template>
          </UPopover>
        </ClientOnly>
      </header>

      <h1 class="sr-only">{{ props.title }}</h1>
      <div class="flex min-h-0 flex-1">
        <div class="flex min-w-0 flex-1 flex-col">
          <slot />
        </div>
        <aside
          v-if="$slots.aside && (props.asidePinned || !panelDocked)"
          class="hidden shrink-0 flex-col border-l border-default"
          :class="props.asidePinned ? 'md:flex' : 'xl:flex'"
          data-shell="aside"
        >
          <slot name="aside" />
        </aside>
      </div>
    </main>

    <!-- The canvas's own panel stack. Floating, it hangs from the top of the window:
         there is no header bar above it on these pages. -->
    <div v-if="panelsReady" class="contents [&>.chrome-panel-stack--overlay]:top-0">
      <LazyUiPanelStack :overlay="overlayActive" />
    </div>
  </div>
</template>
