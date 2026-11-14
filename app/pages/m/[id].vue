<script setup lang="ts">
// A marketplace listing as a REAL page: server-rendered, so a search engine (and a link
// preview) reads the widget's name, description and docs — `/?market=<id>` is the in-app
// overlay of the same listing and stays client-only (the dashboard shell is prerendered).
//
// Everything here comes from /api/public-listing/<id>: the paywall is the server's, so a
// priced widget shows its pitch and its docs, never its code. "Open in Nexow" lands on the
// overlay, where it can be tried, bought or installed.
import { readmeExcerpt } from '~/widgets/docsPublic'
import { formatUsdc } from '~/marketplace/usdc'
import { marketLink } from '~/deeplink/params'
import type { PublicListing } from '~~/server/api/public-listing/[id].get'

const route = useRoute()
const { t } = useI18n({ useScope: 'global' })
const requestUrl = useRequestURL()

const listingId = computed(() => String(route.params.id ?? ''))
const { data, pending } = await useAsyncData(
  () => `public-listing:${listingId.value}`,
  () => $fetch<{ listing: PublicListing | null }>(`/api/public-listing/${listingId.value}`),
  { watch: [listingId] }
)
const listing = computed(() => data.value?.listing ?? null)

const openHref = computed(() => marketLink(listingId.value))
const canonical = computed(() => `${requestUrl.origin}/m/${listingId.value}`)
const author = computed(() => listing.value?.authorDisplayName || listing.value?.authorUsername || '')
const price = computed(() => (listing.value && listing.value.priceUsdc > 0 ? `${formatUsdc(listing.value.priceUsdc)} USDC` : t('marketplace.listingPage.free')))

const description = computed(() => {
  const l = listing.value
  if (!l) return t('marketplace.listingPage.notFoundBody')
  const about = [l.description.trim(), readmeExcerpt(l.docs, 220)].filter(Boolean).join(' — ')
  const text = about || t('marketplace.listingPage.fallbackDescription', { title: l.title, author: author.value })
  return text.length > 300 ? `${text.slice(0, 297)}…` : text
})

useHead(() => ({
  title: listing.value ? `${listing.value.title} · Nexow` : t('marketplace.listingPage.notFoundTitle'),
  link: listing.value ? [{ rel: 'canonical', href: canonical.value }] : [],
  meta: [
    { name: 'description', content: description.value },
    { property: 'og:type', content: 'website' },
    { property: 'og:title', content: listing.value?.title ?? t('marketplace.listingPage.notFoundTitle') },
    { property: 'og:description', content: description.value },
    ...(listing.value ? [{ property: 'og:url', content: canonical.value }] : []),
    ...(listing.value?.image ? [{ property: 'og:image', content: listing.value.image }] : []),
    // An unlisted listing is reachable by its link, never by search.
    ...(!listing.value || listing.value.unlisted ? [{ name: 'robots', content: 'noindex' }] : [])
  ],
  script: listing.value && !listing.value.unlisted
    ? [{
        type: 'application/ld+json',
        innerHTML: JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: listing.value.title,
          description: description.value,
          applicationCategory: 'BusinessApplication',
          operatingSystem: 'Web',
          url: canonical.value,
          author: { '@type': 'Person', name: author.value },
          offers: { '@type': 'Offer', price: String(listing.value.priceUsdc || 0), priceCurrency: 'USD' }
        })
      }]
    : []
}))
</script>

<template>
  <main class="min-h-dvh bg-default text-default">
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:py-10">
      <NuxtLink to="/" class="flex items-center gap-2 text-sm font-semibold text-highlighted">
        <img src="/favicon.png" alt="" class="size-5 rounded" width="20" height="20">
        Nexow
      </NuxtLink>

      <div v-if="pending && !listing" class="text-sm text-muted">…</div>

      <section v-else-if="!listing" class="flex flex-col gap-2 rounded-lg border border-default p-6 text-center">
        <h1 class="text-lg font-semibold text-highlighted">{{ t('marketplace.listingPage.notFoundTitle') }}</h1>
        <p class="text-sm text-muted">{{ t('marketplace.listingPage.notFoundBody') }}</p>
        <UButton to="/" class="mx-auto" color="neutral" variant="subtle" :label="t('marketplace.listingPage.home')" />
      </section>

      <template v-else>
        <header class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-2 text-xs text-muted">
            <UBadge size="sm" color="neutral" variant="subtle" class="capitalize">{{ listing.kind }}</UBadge>
            <span v-if="listing.category" class="capitalize">{{ listing.category }}</span>
            <span aria-hidden="true">·</span>
            <span>{{ t('marketplace.listingPage.installs', { count: listing.installCount }) }}</span>
          </div>
          <h1 class="text-2xl font-semibold leading-tight text-highlighted sm:text-3xl">{{ listing.title }}</h1>
          <p class="flex items-center gap-2 text-sm text-muted">
            <img v-if="listing.authorAvatarUrl" :src="listing.authorAvatarUrl" alt="" class="size-5 rounded-full object-cover" width="20" height="20">
            <span>{{ t('marketplace.listingPage.by', { author }) }}</span>
          </p>
          <p v-if="listing.description" class="whitespace-pre-line text-[15px] leading-6 text-default">{{ listing.description }}</p>
          <div v-if="listing.tags.length" class="flex flex-wrap gap-1">
            <span v-for="tag in listing.tags" :key="tag" class="rounded bg-elevated px-1.5 py-0.5 text-xs text-muted">{{ tag }}</span>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <UButton :to="openHref" size="md" icon="i-lucide-external-link" :label="t('marketplace.listingPage.open')" />
            <span class="text-sm font-medium text-highlighted">{{ price }}</span>
          </div>
        </header>

        <img
          v-if="listing.image"
          :src="listing.image"
          :alt="listing.title"
          class="w-full rounded-lg border border-default object-cover"
          loading="lazy"
        >

        <section v-if="listing.docs" class="flex flex-col gap-2">
          <h2 class="flex items-center gap-1.5 text-sm font-semibold text-highlighted">
            <UIcon name="i-lucide-book-open" class="size-4" />
            {{ t('marketplace.item.docs') }}
          </h2>
          <WidgetsDocsViewer :files="listing.docs" />
        </section>
      </template>
    </div>
  </main>
</template>
