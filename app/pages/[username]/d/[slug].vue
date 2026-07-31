<script setup lang="ts">
// Public, read-only view of a shared dashboard — /<username>/d/<slug>.
//
// Renders the sanitized payload the owner explicitly published (shared_screens
// row): keyless widgets run LIVE in the visitor's sandbox, keyed widgets show
// the frozen snapshot captured at publish time. The header legend and the
// per-tile badges say which is which. This page has no owner chrome at all, so
// "preview as visitor" is literally this URL — what the owner sees here is
// exactly what everyone else sees.
import { parseScreenPayload } from '~/marketplace/assetTypes'
import { parseSharedWidgetMeta } from '~/types/sharedScreens'
import type { PublicSharedScreenSnapshot } from '~/types/sharedScreens'

const route = useRoute()
const { t, locale } = useI18n({ useScope: 'global' })

const username = computed(() => String(route.params.username ?? '').replace(/^@/, '').toLowerCase())
const slug = computed(() => String(route.params.slug ?? '').toLowerCase())

const key = () => `public-screen:${username.value}:${slug.value}`
const fetcher = () => $fetch<PublicSharedScreenSnapshot>(`/api/public-screen/${username.value}/${slug.value}`)
const { data, pending } = import.meta.server
  ? await useAsyncData(key, fetcher, { watch: [username, slug] })
  : useAsyncData(key, fetcher, { lazy: true, watch: [username, slug] })

const profile = computed(() => data.value?.profile ?? null)
const screen = computed(() => data.value?.screen ?? null)
const loading = computed(() => pending.value && !data.value)

const payload = computed(() => screen.value ? parseScreenPayload(screen.value.payload) : null)
const widgetMeta = computed(() => parseSharedWidgetMeta(screen.value?.widgetMeta))

// Legend: how many tiles refresh live vs are frozen, and the freeze date.
const modeCounts = computed(() => {
  const counts = { live: 0, snapshot: 0 }
  for (const w of payload.value?.widgets ?? []) {
    const mode = widgetMeta.value[w.ref]?.mode
    if (mode === 'live') counts.live++
    else if (mode === 'snapshot') counts.snapshot++
  }
  return counts
})

const publishedDate = computed(() => {
  const iso = screen.value?.updatedAt
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(locale.value, { day: 'numeric', month: 'short', year: 'numeric' })
})

const ownerName = computed(() =>
  profile.value?.display_name || (profile.value?.username ? `@${profile.value.username}` : '')
)

const title = computed(() => {
  if (screen.value && ownerName.value) return `${screen.value.title} — ${ownerName.value}`
  return screen.value?.title || t('screens.share.viewer.notFoundTitle')
})

useHead(() => ({
  title: title.value,
  meta: [
    { name: 'description', content: t('screens.share.viewer.description', { name: ownerName.value }) },
    { property: 'og:title', content: title.value }
  ]
}))
</script>

<template>
  <main class="flex h-dvh flex-col bg-default text-default">
    <header class="grid h-14 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-default bg-default/95 px-3 sm:px-6">
      <div class="flex min-w-0 items-center gap-3">
        <NuxtLink
          v-if="profile"
          :to="`/${profile.username}`"
          class="flex min-w-0 shrink items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-elevated"
        >
          <UAvatar :src="profile.avatar_url ?? undefined" :alt="ownerName" size="2xs" />
          <span class="truncate text-sm font-medium text-default">{{ ownerName }}</span>
        </NuxtLink>
        <div v-if="screen" class="hidden h-5 w-px shrink-0 bg-border sm:block" />
        <h1 v-if="screen" class="truncate text-sm font-semibold text-highlighted">{{ screen.title }}</h1>
      </div>

      <div class="flex shrink-0 items-center gap-3">
        <!-- Legend: which data refreshes, which is frozen (and since when). -->
        <div v-if="screen" class="hidden items-center gap-3 text-xs text-muted md:flex">
          <span v-if="modeCounts.live" class="inline-flex items-center gap-1.5">
            <span class="relative flex size-1.5">
              <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-success/60" />
              <span class="relative inline-flex size-1.5 rounded-full bg-success" />
            </span>
            {{ t('screens.share.viewer.legendLive', { count: modeCounts.live }) }}
          </span>
          <span v-if="modeCounts.snapshot" class="inline-flex items-center gap-1.5">
            <UIcon name="i-lucide-camera" class="size-3 text-warning" />
            {{ t('screens.share.viewer.legendSnapshot', { count: modeCounts.snapshot, date: publishedDate }) }}
          </span>
        </div>
        <UBadge color="neutral" variant="soft" size="sm" icon="i-lucide-eye">
          {{ t('screens.share.viewer.readOnly') }}
        </UBadge>
        <UButton
          to="/"
          icon="i-lucide-layout-dashboard"
          color="neutral"
          variant="soft"
          size="xs"
          class="shrink-0"
        >
          <span class="hidden sm:inline">Nexow</span>
        </UButton>
      </div>
    </header>

    <div class="relative min-h-0 flex-1">
      <div v-if="loading" class="flex h-full flex-col items-center justify-center gap-3 text-center">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
        <p class="text-sm font-medium text-muted">{{ t('screens.share.viewer.loading') }}</p>
      </div>

      <ShareSharedScreenView
        v-else-if="screen && payload"
        :payload="payload"
        :widget-meta="widgetMeta"
        :share-id="screen.id"
        :updated-at="screen.updatedAt"
      />

      <div v-else class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <UIcon name="i-lucide-monitor-off" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ t('screens.share.viewer.notFound') }}</p>
        <UButton
          v-if="profile"
          :to="`/${profile.username}`"
          color="neutral"
          variant="soft"
          size="xs"
          icon="i-lucide-arrow-left"
        >
          {{ t('screens.share.viewer.backToProfile', { name: ownerName }) }}
        </UButton>
      </div>
    </div>
  </main>
</template>
