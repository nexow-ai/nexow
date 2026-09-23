<script setup lang="ts">
// Public changelog — first page of CHANGELOG.md only. Older releases load on demand
// so the SSR HTML stays small (the full file is ~480 KB of markdown).
import { CHANGELOG_PAGE_SIZE, type ChangelogPage } from '~/utils/parseChangelog'

const highlights = [
  {
    icon: 'i-lucide-sparkles',
    title: 'Release highlights',
    body: 'Follow new features, polish, and product improvements as they land.'
  },
  {
    icon: 'i-lucide-bug',
    title: 'Fixes',
    body: 'Track resolved bugs, stability work, and behavior changes.'
  },
  {
    icon: 'i-lucide-git-commit-horizontal',
    title: 'Generated from commits',
    body: 'The changelog is produced from Conventional Commit history.'
  }
]

useHead({
  title: 'Changelog',
  meta: [
    { name: 'description', content: 'Release notes and notable changes for Nexow.' },
    { property: 'og:title', content: 'Nexow — Changelog' },
    { property: 'og:description', content: 'Release notes and notable changes for Nexow.' }
  ]
})

const { data: firstPage } = await useAsyncData(
  'docs-changelog',
  () => $fetch<ChangelogPage>('/api/docs/changelog', { query: { offset: 0, limit: CHANGELOG_PAGE_SIZE } })
)

const extra = ref<string[]>([])
const nextOffset = ref(CHANGELOG_PAGE_SIZE)
const hasMore = ref(true)
const loadingMore = ref(false)

watchEffect(() => {
  const page = firstPage.value
  if (!page) return
  hasMore.value = page.hasMore
  nextOffset.value = page.offset + page.limit
})

const markdown = computed(() => {
  const first = firstPage.value?.markdown ?? ''
  return [first, ...extra.value].filter(Boolean).join('\n\n')
})

async function loadOlder() {
  if (loadingMore.value || !hasMore.value) return
  loadingMore.value = true
  try {
    const page = await $fetch<ChangelogPage>('/api/docs/changelog', {
      query: { offset: nextOffset.value, limit: CHANGELOG_PAGE_SIZE }
    })
    extra.value.push(page.markdown)
    hasMore.value = page.hasMore
    nextOffset.value = page.offset + page.limit
  }
  finally {
    loadingMore.value = false
  }
}
</script>

<template>
  <div class="h-dvh overflow-y-auto bg-default text-default">
    <header class="sticky top-0 z-10 border-b border-default bg-default/90 backdrop-blur">
      <div class="mx-auto flex h-12 max-w-4xl items-center gap-3 px-4">
        <NuxtLink
          to="/docs"
          class="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-highlighted"
        >
          <UIcon name="i-lucide-arrow-left" class="size-4" />
          Docs
        </NuxtLink>
        <span class="text-sm font-semibold text-highlighted">Changelog</span>
        <NuxtLink
          to="/"
          class="ml-auto inline-flex items-center gap-1.5 rounded-full border border-default bg-elevated px-3 py-1.5 text-sm font-medium text-highlighted shadow-sm transition hover:bg-accented"
        >
          <UIcon name="i-lucide-layout-dashboard" class="size-4" />
          Open app
        </NuxtLink>
      </div>
    </header>

    <main class="mx-auto max-w-4xl px-4 py-8 sm:py-10">
      <section class="relative overflow-hidden rounded-3xl border border-default bg-elevated/50 p-6 shadow-sm sm:p-8">
        <div class="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />
        <div class="max-w-2xl">
          <p class="mb-3 inline-flex items-center gap-2 rounded-full border border-default bg-default px-3 py-1 text-xs font-medium text-muted">
            <UIcon name="i-lucide-scroll-text" class="size-3.5 text-primary" />
            Product updates
          </p>
          <h1 class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">
            Changelog
          </h1>
          <p class="mt-4 text-base leading-7 text-muted">
            A running history of shipped features, fixes, and technical improvements in Nexow.
          </p>
        </div>

        <div class="mt-6 grid gap-3 sm:grid-cols-3">
          <article
            v-for="item in highlights"
            :key="item.title"
            class="rounded-2xl border border-default bg-default/70 p-4"
          >
            <UIcon :name="item.icon" class="mb-3 size-5 text-primary" />
            <h2 class="text-sm font-semibold text-highlighted">
              {{ item.title }}
            </h2>
            <p class="mt-1 text-sm leading-6 text-muted">
              {{ item.body }}
            </p>
          </article>
        </div>
      </section>

      <section class="mt-8 rounded-3xl border border-default bg-default p-5 shadow-sm sm:p-7">
        <ConnectionsMarkdownView :source="markdown" />
        <div v-if="hasMore" class="mt-6 flex justify-center">
          <UButton
            color="neutral"
            variant="outline"
            :loading="loadingMore"
            icon="i-lucide-history"
            @click="loadOlder"
          >
            Older releases
          </UButton>
        </div>
      </section>
    </main>
  </div>
</template>
