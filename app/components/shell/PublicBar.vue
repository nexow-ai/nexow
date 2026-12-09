<script setup lang="ts">
// The bar across the top of a PUBLIC page — the community's feed, a profile — which
// someone reaches from a shared link, a search result, or signed out.
//
// It is deliberately all there is: these pages are not a second app with its own
// navigation (that was the app shell, and it only ever showed a fraction of what the
// panels do). They are a way in. So the bar says whose page this is, offers the
// sibling views when the page has some, and leads to the app:
//
//   [Nexow]  Title   [sections]                    [Open Nexow] [Sign up]
//
// Structure is CSS only, never `isPhone`: these pages are server-rendered, and a
// structure that depends on a client-only media query would not hydrate. What
// depends on the session (which buttons) is client-only, behind a placeholder of
// the same footprint.
export interface PublicBarSection {
  to: string
  label: string
  icon?: string
}

const props = defineProps<{
  /** The page's name: shown beside the mark, and its <h1>. */
  title: string
  /** The page's sibling views (Explore ⇄ Feed): links, so each has its own address. */
  sections?: PublicBarSection[]
  /** Label of the section links' <nav>. */
  sectionsLabel?: string
  /** A parent page to go back to (a profile → the community). */
  back?: { to: string, label: string } | null
}>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const route = useRoute()
const isCurrent = (to: string) => route.path === to
</script>

<template>
  <header
    class="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-default bg-default/90 px-2 backdrop-blur sm:px-4"
    data-public-bar
  >
    <UButton
      v-if="props.back"
      :to="props.back.to"
      icon="i-lucide-chevron-left"
      color="neutral"
      variant="ghost"
      size="sm"
      square
      :aria-label="props.back.label"
      data-public-bar-back
    />
    <NuxtLink
      to="/"
      class="flex h-9 shrink-0 items-center gap-2 rounded-lg px-1.5 text-highlighted outline-none transition-colors hover:bg-elevated focus-visible:ring-2 focus-visible:ring-primary"
      :aria-label="t('community.publicPage.openApp')"
    >
      <UiNexowMarkIcon size="md" class="shrink-0" />
    </NuxtLink>
    <!-- On a phone the sibling views say where you are; the name stays the heading
         for assistive tech and comes back from sm. A page without them keeps it. -->
    <h1
      class="min-w-0 truncate text-sm font-semibold text-highlighted sm:text-base"
      :class="props.sections?.length ? 'max-sm:sr-only' : ''"
    >
      {{ props.title }}
    </h1>

    <nav
      v-if="props.sections?.length"
      class="flex min-w-0 items-center gap-1 overflow-x-auto sm:ml-2"
      :aria-label="props.sectionsLabel"
      data-public-bar-sections
    >
      <NuxtLink
        v-for="s in props.sections"
        :key="s.to"
        :to="s.to"
        :aria-current="isCurrent(s.to) ? 'page' : undefined"
        class="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
        :class="isCurrent(s.to) ? 'bg-primary/10 text-primary' : 'text-muted hover:bg-elevated hover:text-highlighted'"
      >
        <UIcon v-if="s.icon" :name="s.icon" class="size-4 shrink-0 max-sm:hidden" />
        {{ s.label }}
      </NuxtLink>
    </nav>

    <div class="ml-auto flex shrink-0 items-center gap-1.5">
      <slot name="actions" />
      <ClientOnly>
        <UButton
          to="/"
          :label="t('community.publicPage.openApp')"
          icon="i-lucide-layout-dashboard"
          :color="auth.isAuthenticated.value ? 'primary' : 'neutral'"
          :variant="auth.isAuthenticated.value ? 'solid' : 'ghost'"
          size="sm"
          :ui="{ label: 'hidden sm:inline' }"
          :aria-label="t('community.publicPage.openApp')"
          data-public-bar-open
        />
        <UButton
          v-if="!auth.isAuthenticated.value"
          :label="t('account.profile.signUp')"
          icon="i-lucide-user-plus"
          color="primary"
          variant="solid"
          size="sm"
          data-public-bar-signup
          @click="openAuth('email')"
        />
        <template #fallback>
          <span class="nexow-skeleton h-8 w-24 animate-pulse rounded-lg bg-elevated/40" aria-hidden="true" />
        </template>
      </ClientOnly>
    </div>
  </header>
</template>
