<script setup lang="ts">
// Public changelog — renders the generated CHANGELOG.md for /docs/changelog links.
import changelog from '../../../CHANGELOG.md?raw'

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
        <ConnectionsMarkdownView :source="changelog" />
      </section>
    </main>
  </div>
</template>
