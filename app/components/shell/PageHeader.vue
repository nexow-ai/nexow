<script setup lang="ts">
// The head of a full page of the app shell: the same bar a panel's page has (see
// `.panel-page-column .chrome-panel-header` in main.css) — one height, one inset,
// one title size — so a page the shell draws itself (the community pages) and a page
// a panel draws (Settings, Marketplace…) read as one grammar:
//
//   [‹ back]  [icon] Title   [section tabs]                  [actions]
//
// `sections` are the page's sibling views (Explore ⇄ Feed): links, so each has its
// own address and the browser's back button walks them; the current one is marked
// `aria-current="page"` and drawn like the tabs of a panel page.
export interface ShellSection {
  to: string
  label: string
  icon?: string
}

const props = defineProps<{
  title: string
  icon?: string
  /** A parent page to go back to (a profile → the community). */
  back?: { to: string, label: string } | null
  sections?: ShellSection[]
  /** Label of the section links' <nav>. */
  sectionsLabel?: string
}>()
defineSlots<{ actions?: () => unknown }>()

const route = useRoute()
const isCurrent = (to: string) => route.path === to
</script>

<template>
  <header class="shell-page-header flex h-12 shrink-0 md:h-14 items-center gap-2 border-b border-default px-3 sm:px-5" data-shell="page-header">
    <UButton
      v-if="props.back"
      :to="props.back.to"
      icon="i-lucide-chevron-left"
      color="neutral"
      variant="ghost"
      size="sm"
      square
      class="-ml-1.5"
      :aria-label="props.back.label"
    />
    <!-- The phone's top bar already carries the title (ShellFrame). -->
    <div class="hidden min-w-0 items-center gap-2 md:flex">
      <UIcon v-if="props.icon" :name="props.icon" class="size-4 shrink-0 text-muted" />
      <h2 class="truncate text-base font-semibold text-highlighted">{{ props.title }}</h2>
    </div>
    <nav
      v-if="props.sections?.length"
      class="flex min-w-0 items-center gap-1 overflow-x-auto md:ml-2"
      :aria-label="props.sectionsLabel"
      data-shell="sections"
    >
      <NuxtLink
        v-for="s in props.sections"
        :key="s.to"
        :to="s.to"
        :aria-current="isCurrent(s.to) ? 'page' : undefined"
        class="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
        :class="isCurrent(s.to) ? 'bg-primary/10 text-primary' : 'text-muted hover:bg-elevated hover:text-highlighted'"
      >
        <UIcon v-if="s.icon" :name="s.icon" class="size-4 shrink-0" />
        {{ s.label }}
      </NuxtLink>
    </nav>
    <div class="ml-auto flex shrink-0 items-center gap-1">
      <slot name="actions" />
    </div>
  </header>
</template>
