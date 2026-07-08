<script setup lang="ts">
// Public changelog — renders the generated CHANGELOG.md for /docs/changelog links.
import changelog from '../../../CHANGELOG.md?raw'
</script>

<template>
  <div class="min-h-dvh bg-default text-default">
    <header class="sticky top-0 z-10 border-b border-default bg-default/90 backdrop-blur">
      <div class="mx-auto flex h-12 max-w-3xl items-center gap-3 px-4">
        <NuxtLink
          to="/"
          class="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-highlighted"
        >
          <UIcon name="i-lucide-arrow-left" class="size-4" />
          Nexow
        </NuxtLink>
        <span class="text-sm font-semibold text-highlighted">Changelog</span>
      </div>
    </header>

    <main class="mx-auto max-w-3xl px-4 py-6">
      <ConnectionsMarkdownView :source="changelog" />
    </main>
  </div>
</template>
