<script setup lang="ts">
// Public privacy policy — renders docs/PRIVACY.md for /docs/privacy links (cookie banner, etc.).
import privacy from '../../../docs/PRIVACY.md?raw'

const highlights = [
  {
    icon: 'i-lucide-monitor-check',
    title: 'Local-first',
    body: 'Your dashboards, widgets, and connector settings stay in browser storage by default.'
  },
  {
    icon: 'i-lucide-key-round',
    title: 'Credentials stay controlled',
    body: 'Venue keys and BYOK AI keys live in IndexedDB unless you explicitly include them in backup or sync.'
  },
  {
    icon: 'i-lucide-cookie',
    title: 'No ad tracking',
    body: 'Nexow uses first-party storage for preferences, not third-party advertising cookies.'
  }
]

useHead({
  title: 'Privacy policy',
  meta: [
    { name: 'description', content: 'How Nexow handles your data, cookies, and optional cloud sync.' },
    { property: 'og:title', content: 'Nexow — Privacy policy' },
    { property: 'og:description', content: 'How Nexow handles your data, cookies, and optional cloud sync.' }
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
        <span class="text-sm font-semibold text-highlighted">Privacy policy</span>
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
            <UIcon name="i-lucide-shield-check" class="size-3.5 text-primary" />
            Last updated 8 July 2026
          </p>
          <h1 class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">
            Privacy policy
          </h1>
          <p class="mt-4 text-base leading-7 text-muted">
            Nexow is local-first: your workspace starts in your browser, accounts are optional,
            and cloud features only activate when you choose them.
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
        <ConnectionsMarkdownView :source="privacy" class="privacy-policy" />
      </section>
    </main>
  </div>
</template>
