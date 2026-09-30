<script setup lang="ts">
// Public docs index. The links are derived from sibling docs pages so /docs stays
// current as new app/pages/docs/*.vue routes are added.
const pageModules = import.meta.glob('./*.vue')

const docMeta: Record<string, { title: string, description: string, icon: string }> = {
  changelog: {
    title: 'Changelog',
    description: 'Release notes and notable product changes.',
    icon: 'i-lucide-scroll-text'
  },
  'delete-account': {
    title: 'Delete your account',
    description: 'How to delete your Nexow account, what is deleted, what is kept and when.',
    icon: 'i-lucide-user-x'
  },
  privacy: {
    title: 'Privacy policy',
    description: 'How Nexow handles local data, cookies, credentials, and optional cloud sync.',
    icon: 'i-lucide-shield-check'
  }
}

function titleFromSlug(slug: string) {
  return slug
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

const docs = Object.keys(pageModules)
  .map((path) => path.match(/^\.\/(.+)\.vue$/)?.[1])
  .filter((slug): slug is string => Boolean(slug && slug !== 'index'))
  .sort((a, b) => {
    const order = ['privacy', 'delete-account', 'changelog']
    const ai = order.indexOf(a)
    const bi = order.indexOf(b)
    if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
    return a.localeCompare(b)
  })
  .map((slug) => ({
    slug,
    to: `/docs/${slug}`,
    title: docMeta[slug]?.title ?? titleFromSlug(slug),
    description: docMeta[slug]?.description ?? 'Read this Nexow documentation page.',
    icon: docMeta[slug]?.icon ?? 'i-lucide-file-text'
  }))

useHead({
  title: 'Docs',
  meta: [
    { name: 'description', content: 'Browse Nexow documentation, policies, and release notes.' },
    { property: 'og:title', content: 'Nexow docs' },
    { property: 'og:description', content: 'Browse Nexow documentation, policies, and release notes.' }
  ]
})
</script>

<template>
  <div class="h-dvh overflow-y-auto bg-default text-default">
    <header class="sticky top-0 z-10 border-b border-default bg-default/90 backdrop-blur">
      <div class="mx-auto flex h-12 max-w-4xl items-center gap-3 px-4">
        <NuxtLink
          to="/"
          class="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-highlighted"
        >
          <UIcon name="i-lucide-arrow-left" class="size-4" />
          Nexow
        </NuxtLink>
        <span class="text-sm font-semibold text-highlighted">Docs</span>
      </div>
    </header>

    <main class="mx-auto max-w-4xl px-4 py-8 sm:py-10">
      <section class="relative overflow-hidden rounded-3xl border border-default bg-elevated/50 p-6 shadow-sm sm:p-8">
        <div class="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />
        <p class="mb-3 inline-flex items-center gap-2 rounded-full border border-default bg-default px-3 py-1 text-xs font-medium text-muted">
          <UIcon name="i-lucide-book-open" class="size-3.5 text-primary" />
          Documentation
        </p>
        <h1 class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">
          Nexow docs
        </h1>
        <p class="mt-4 max-w-2xl text-base leading-7 text-muted">
          Browse public docs, policies, and release notes for the Nexow app.
        </p>
      </section>

      <section class="mt-6 grid gap-3 sm:grid-cols-2">
        <NuxtLink
          v-for="doc in docs"
          :key="doc.to"
          :to="doc.to"
          class="group rounded-2xl border border-default bg-default p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md"
        >
          <div class="flex items-start gap-4">
            <span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-elevated text-primary ring-1 ring-default">
              <UIcon :name="doc.icon" class="size-5" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="flex items-center justify-between gap-3">
                <span class="font-semibold text-highlighted">{{ doc.title }}</span>
                <UIcon name="i-lucide-arrow-up-right" class="size-4 shrink-0 text-muted transition group-hover:text-primary" />
              </span>
              <span class="mt-1 block text-sm leading-6 text-muted">{{ doc.description }}</span>
              <span class="mt-3 block text-xs font-medium text-dimmed">{{ doc.to }}</span>
            </span>
          </div>
        </NuxtLink>
      </section>
    </main>
  </div>
</template>
