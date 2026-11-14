<script setup lang="ts">
// Community gallery for an empty widget. Search, category and price filters, and a
// grid of the latest marketplace widgets — free and paid — as the Store's 9:16 phone
// cards (picture edge to edge, details on the frosted glass). Picking one fills
// THIS widget (the box the hero is sitting in) rather than opening the side panel
// or dropping a second box. A priced listing the viewer hasn't bought goes through
// the same purchase gate as the marketplace, then lands here once it settles.
import { onBeforeUnmount, ref, watch } from 'vue'
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import { categoryIcon as categoryIconFor, categoryLabelKey } from '~/widgets/categoryStyle'
import { formatUsdc } from '~/marketplace/usdc'
import { compactCount } from '~/marketplace/cardStats'
import { textTileBackground } from '~/utils/community/postVisual'
import {
  originFromInstall,
  parseAssetPreview,
  type AssetInstallResult
} from '~/marketplace/assetTypes'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'
import { libraryInputFromArtifact, resolveActiveWidgetVersion } from '~/utils/community/widgetArtifact'
import { copiedLineage, type LineageInstall } from '~/widgets/lineage'
import { notify } from '~/utils/notify'

const props = defineProps<{ widgetId: string }>()

const emit = defineEmits<{
  close: []
  applied: []
}>()

const { t } = useI18n({ useScope: 'global' })
const { browse, fetchForInstallOrPrice } = useMarketplaceAssets()
const { applyInstalledWidget } = useDashboards()
const { notifyMissingConnectors } = useMissingConnectorNotice()
const { userId } = useAuth()
const { openAuth } = useAuthModal()

const PAGE = 24

const query = ref('')
const category = ref<string | null>(null)
const priceFilter = ref<'all' | 'free' | 'paid'>('all')
const sort = ref<'recent' | 'installs'>('recent')
const rows = ref<CatalogueAsset[]>([])
const loading = ref(false)
const done = ref(false)
const busyId = ref<string | null>(null)

const checkoutRow = ref<CatalogueAsset | null>(null)
const gateOpen = ref(false)
const checkoutOpen = ref(false)

let seq = 0
let timer: ReturnType<typeof setTimeout> | null = null

const hasFilters = computed(
  () => !!query.value.trim() || category.value !== null || priceFilter.value !== 'all'
)

const dismissible = computed(() => !busyId.value && !gateOpen.value && !checkoutOpen.value)

function categoryLabel(slug: string) {
  return t(categoryLabelKey(slug), slug)
}

function categoryIcon(slug: string) {
  return categoryIconFor(slug)
}

function authorName(row: CatalogueAsset) {
  return row.authorDisplayName || row.authorUsername || t('community.post.unnamed')
}

function authorInitial(row: CatalogueAsset) {
  const name = authorName(row).trim()
  return (name.charAt(0) || '?').toUpperCase()
}

function locked(row: CatalogueAsset) {
  return row.priceUsdc > 0 && !row.owned
}

/** The listing's own cover photo: it fills the phone card. */
function coverImage(row: CatalogueAsset): string | null {
  return row.cover?.type === 'image' && row.cover.url ? row.cover.url : null
}

/** The widget's capture: not ours to crop, so it is fitted over a blur of itself. */
function widgetPicture(row: CatalogueAsset): string | null {
  const preview = parseAssetPreview('widget', row.preview)
  return preview?.kind === 'widget' && preview.thumbnail ? preview.thumbnail : null
}

function chipClass(active: boolean) {
  return active
    ? 'bg-primary/15 text-highlighted ring-1 ring-inset ring-primary/40'
    : 'bg-elevated/60 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'
}

async function fetchPage(reset: boolean) {
  const ticket = ++seq
  loading.value = true
  try {
    const page = await browse({
      kind: 'widget',
      query: query.value,
      category: category.value,
      price: priceFilter.value === 'all' ? null : priceFilter.value,
      sort: sort.value,
      limit: PAGE,
      offset: reset ? 0 : rows.value.length
    })
    if (ticket !== seq) return
    rows.value = reset ? page : [...rows.value, ...page]
    done.value = page.length < PAGE
  } catch {
    if (ticket !== seq) return
    if (reset) rows.value = []
    done.value = true
  } finally {
    if (ticket === seq) loading.value = false
  }
}

function clearFilters() {
  query.value = ''
  category.value = null
  priceFilter.value = 'all'
}

watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { void fetchPage(true) }, 280)
})
watch([category, priceFilter, sort], () => { void fetchPage(true) }, { immediate: true })

onBeforeUnmount(() => { if (timer) clearTimeout(timer) })

async function installResult(result: AssetInstallResult, row: CatalogueAsset) {
  if (result.kind !== 'widget') {
    notify({ level: 'error', title: t('widget.emptyHeroCommunityApplyFailed'), force: true })
    return
  }
  const artifact = result.payload as WidgetArtifact
  if (!resolveActiveWidgetVersion(artifact)) {
    notify({ level: 'error', title: t('widget.emptyHeroCommunityApplyFailed'), force: true })
    return
  }
  const input = libraryInputFromArtifact(artifact)
  const at = Date.now()
  const install: LineageInstall = {
    source: 'marketplace',
    at,
    assetId: result.assetId,
    assetVersion: result.version,
    rootAssetId: result.rootId,
    ...(result.authorId ? { authorId: result.authorId } : {}),
    ...(result.authorUsername ? { authorUsername: result.authorUsername } : {})
  }
  const ok = await applyInstalledWidget(props.widgetId, {
    title: input.title || row.title,
    versions: input.versions,
    activeVersionId: input.activeVersionId,
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.lineage ? { lineage: copiedLineage(input.lineage, install) } : {}),
    ...(input.ancestry ? { ancestry: input.ancestry } : {}),
    origin: originFromInstall(result, at),
    ...(input.api ? { api: input.api } : {}),
    ...(input.chat?.length ? { chat: input.chat } : {})
  })
  if (!ok) {
    notify({ level: 'error', title: t('widget.emptyHeroCommunityApplyFailed'), force: true })
    return
  }
  void notifyMissingConnectors(artifact.connectors)
  emit('applied')
}

async function installRow(row: CatalogueAsset) {
  if (busyId.value) return
  busyId.value = row.assetId
  try {
    const { result, payment } = await fetchForInstallOrPrice(row.assetId)
    if (payment) {
      checkoutRow.value = row
      gateOpen.value = true
      return
    }
    if (!result) {
      notify({ level: 'error', title: t('widget.emptyHeroCommunityApplyFailed'), force: true })
      return
    }
    await installResult(result, row)
  } catch {
    notify({ level: 'error', title: t('widget.emptyHeroCommunityApplyFailed'), force: true })
  } finally {
    busyId.value = null
  }
}

function onPick(row: CatalogueAsset) {
  if (busyId.value) return
  if (locked(row)) {
    if (!userId.value) {
      openAuth('email')
      notify({ level: 'info', title: t('marketplace.buy.errors.notSignedIn'), force: true })
      return
    }
    checkoutRow.value = row
    gateOpen.value = true
    return
  }
  void installRow(row)
}

function continueToCheckout() {
  gateOpen.value = false
  checkoutOpen.value = true
}

async function onPurchased(assetId: string) {
  checkoutOpen.value = false
  const row = rows.value.find((r) => r.assetId === assetId) ?? checkoutRow.value
  if (!row) return
  row.owned = true
  await installRow(row)
}

function onOpenChange(open: boolean) {
  if (!open) emit('close')
}
</script>

<template>
  <UiModal
    :open="true"
    :title="t('widget.emptyHeroCommunityTitle')"
    :dismissible="dismissible"
    :ui="{
      content: 'ring-0 shadow-none bg-transparent divide-y-0 overflow-visible w-[min(76rem,calc(100vw-1.5rem))] max-w-none sm:max-w-none'
    }"
    @update:open="onOpenChange"
  >
    <template #content>
      <section class="community-browse modal-glass relative flex h-[min(44rem,calc(100dvh-2rem))] flex-col overflow-hidden bg-transparent">
        <span class="community-glow" aria-hidden="true" />
        <span class="community-glow community-glow--end" aria-hidden="true" />

        <button
          type="button"
          class="absolute end-3 top-3 z-10 flex size-8 items-center justify-center rounded-full text-muted transition-colors hover:bg-elevated/80 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :aria-label="t('common.close')"
          :disabled="!dismissible"
          @click="emit('close')"
        >
          <UIcon name="i-lucide-x" class="size-4" />
        </button>

        <header class="relative shrink-0 px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
          <div class="flex items-center gap-2.5 pe-10">
            <span class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary ring-1 ring-inset ring-primary/25">
              <UIcon name="i-lucide-users" class="size-4" />
            </span>
            <div class="min-w-0">
              <h2 class="text-base font-semibold tracking-tight text-highlighted sm:text-lg">
                {{ t('widget.emptyHeroCommunityTitle') }}
              </h2>
              <p class="text-[12px] leading-relaxed text-muted">
                {{ t('widget.emptyHeroCommunitySubtitle') }}
              </p>
            </div>
          </div>

          <div class="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <UInput
              v-model="query"
              icon="i-lucide-search"
              size="md"
              class="min-w-0 flex-1"
              :placeholder="t('marketplace.searchPlaceholder')"
              :aria-label="t('marketplace.searchPlaceholder')"
            />
            <div class="flex shrink-0 gap-1" role="group" :aria-label="t('marketplace.sortLabel')">
              <button
                type="button"
                class="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors"
                :class="chipClass(sort === 'recent')"
                :aria-pressed="sort === 'recent'"
                @click="sort = 'recent'"
              >
                <UIcon name="i-lucide-clock" class="size-3.5" />
                {{ t('marketplace.sortRecent') }}
              </button>
              <button
                type="button"
                class="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors"
                :class="chipClass(sort === 'installs')"
                :aria-pressed="sort === 'installs'"
                @click="sort = 'installs'"
              >
                <UIcon name="i-lucide-flame" class="size-3.5" />
                {{ t('marketplace.sortInstalls') }}
              </button>
            </div>
          </div>
        </header>

        <div class="relative shrink-0 space-y-2 border-b border-default px-4 pb-3 sm:px-6">
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
              :class="chipClass(priceFilter === 'all')"
              :aria-pressed="priceFilter === 'all'"
              @click="priceFilter = 'all'"
            >
              <UIcon name="i-lucide-circle-dollar-sign" class="size-3" />
              {{ t('marketplace.priceAll') }}
            </button>
            <button
              type="button"
              class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
              :class="chipClass(priceFilter === 'free')"
              :aria-pressed="priceFilter === 'free'"
              @click="priceFilter = 'free'"
            >
              <UIcon name="i-lucide-gift" class="size-3" />
              {{ t('marketplace.free') }}
            </button>
            <button
              type="button"
              class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
              :class="chipClass(priceFilter === 'paid')"
              :aria-pressed="priceFilter === 'paid'"
              @click="priceFilter = 'paid'"
            >
              <UIcon name="i-lucide-coins" class="size-3" />
              {{ t('marketplace.priceOnlyPaid') }}
            </button>
          </div>

          <div class="community-chips -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            <button
              type="button"
              class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
              :class="chipClass(category === null)"
              :aria-pressed="category === null"
              @click="category = null"
            >
              <UIcon name="i-lucide-layout-grid" class="size-3" />
              {{ t('marketplace.allCategories') }}
            </button>
            <button
              v-for="slug in WIDGET_CATEGORIES"
              :key="slug"
              type="button"
              class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
              :class="chipClass(category === slug)"
              :aria-pressed="category === slug"
              @click="category = category === slug ? null : slug"
            >
              <UIcon :name="categoryIcon(slug)" class="size-3" />
              {{ categoryLabel(slug) }}
            </button>
          </div>
        </div>

        <div class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          <div
            v-if="loading && !rows.length"
            class="community-grid grid gap-2"
            role="status"
          >
            <span class="sr-only">{{ t('marketplace.loadingShelf') }}</span>
            <USkeleton
              v-for="n in 10"
              :key="n"
              class="aspect-[9/16] w-full rounded-2xl"
              aria-hidden="true"
            />
          </div>

          <div
            v-else-if="!rows.length"
            class="flex h-full min-h-48 flex-col items-center justify-center gap-3 px-6 text-center"
          >
            <span class="flex size-12 items-center justify-center rounded-2xl bg-elevated text-muted ring-1 ring-inset ring-default">
              <UIcon name="i-lucide-store" class="size-5" />
            </span>
            <p class="max-w-xs text-sm text-muted">
              {{ hasFilters ? t('widget.emptyHeroCommunityEmpty') : t('widget.emptyHeroCommunityShelfEmpty') }}
            </p>
            <button
              v-if="hasFilters"
              type="button"
              class="rounded-full bg-elevated px-3 py-1.5 text-[12px] font-medium text-highlighted ring-1 ring-inset ring-default transition-colors hover:bg-elevated/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              @click="clearFilters"
            >
              {{ t('widget.emptyHeroCommunityClear') }}
            </button>
          </div>

          <template v-else>
            <!-- Phone cards (main.css → "Phone cards"), like the Store and Discover. The
                 glass stays on: this is a picker, and Use / the price is the point. -->
            <div class="community-grid grid gap-2">
              <button
                v-for="(row, index) in rows"
                :key="row.assetId"
                type="button"
                class="community-card phone-card relative aspect-[9/16] w-full min-w-0 overflow-hidden rounded-2xl bg-elevated text-left focus:outline-none disabled:pointer-events-none disabled:opacity-60"
                :class="{ 'community-card--locked': locked(row) }"
                :style="{ '--d': `${Math.min(index, 11) * 40}ms` }"
                :disabled="!!busyId"
                :aria-label="row.title"
                data-testid="community-browse-card"
                @click="onPick(row)"
              >
                <!-- The picture: the listing's cover fills the card, a widget capture is
                     fitted over a blur of itself, else generated art and the category. -->
                <img
                  v-if="coverImage(row)"
                  :src="coverImage(row)!"
                  alt=""
                  class="absolute inset-0 size-full object-cover"
                  loading="lazy"
                >
                <template v-else-if="widgetPicture(row)">
                  <img
                    :src="widgetPicture(row)!"
                    alt=""
                    aria-hidden="true"
                    class="phone-backdrop absolute inset-0 size-full object-cover"
                    loading="lazy"
                  >
                  <img
                    :src="widgetPicture(row)!"
                    alt=""
                    class="absolute inset-0 size-full object-contain"
                    loading="lazy"
                  >
                </template>
                <span
                  v-else
                  class="absolute inset-0 flex items-center justify-center"
                  :style="{ background: textTileBackground(row.assetId) }"
                >
                  <span class="flex size-14 items-center justify-center rounded-full bg-white/18 shadow-xl ring-1 ring-white/35 backdrop-blur-sm">
                    <UIcon :name="categoryIcon(row.category)" class="size-7 text-white" />
                  </span>
                </span>

                <!-- Badges: the price (or Free / Owned) and the category. -->
                <span class="pointer-events-none absolute inset-x-2 top-2 flex items-start justify-between gap-1.5">
                  <span class="phone-badge shrink-0 tabular-nums" :class="{ 'phone-badge--primary': locked(row) }">
                    <UIcon :name="locked(row) ? 'i-lucide-lock' : row.priceUsdc > 0 ? 'i-lucide-coins' : 'i-lucide-gift'" class="size-3" />
                    {{ row.priceUsdc > 0 ? (row.owned ? t('marketplace.owned') : formatUsdc(row.priceUsdc)) : t('marketplace.free') }}
                  </span>
                  <span class="phone-badge min-w-0">
                    <UIcon :name="categoryIcon(row.category)" class="size-3 shrink-0" />
                    <span class="truncate">{{ categoryLabel(row.category) }}</span>
                  </span>
                </span>

                <!-- The glass: what it is, who made it, and Use / the price. -->
                <span class="phone-glass absolute inset-x-2 bottom-2 flex flex-col gap-1.5 rounded-xl p-2.5 text-white">
                  <span class="line-clamp-2 text-[13px] font-semibold leading-4 drop-shadow-sm">{{ row.title }}</span>
                  <span v-if="row.description" class="phone-glass-extra line-clamp-2 text-[11px] leading-4 text-white/80">
                    {{ row.description }}
                  </span>
                  <span class="flex min-w-0 items-center gap-1.5">
                    <img
                      v-if="row.authorAvatarUrl"
                      :src="row.authorAvatarUrl"
                      alt=""
                      class="size-4 shrink-0 rounded-full object-cover ring-1 ring-white/30"
                    >
                    <span
                      v-else
                      class="flex size-4 shrink-0 items-center justify-center rounded-full bg-white/20 text-[9px] font-semibold"
                    >{{ authorInitial(row) }}</span>
                    <span class="min-w-0 flex-1 truncate text-[11px] text-white/75">{{ authorName(row) }}</span>
                    <span
                      v-if="row.installCount > 0"
                      class="inline-flex shrink-0 items-center gap-0.5 text-[10px] tabular-nums text-white/70"
                    >
                      <UIcon name="i-lucide-download" class="size-3" />
                      {{ compactCount(row.installCount) }}
                    </span>
                  </span>
                  <span
                    class="inline-flex h-7 items-center justify-center gap-1 rounded-full text-[11px] font-semibold"
                    :class="locked(row) ? 'bg-primary text-inverted' : 'bg-white/15 text-white ring-1 ring-inset ring-white/20'"
                  >
                    <UIcon :name="locked(row) ? 'i-lucide-lock' : 'i-lucide-plus'" class="size-3" />
                    {{ locked(row) ? formatUsdc(row.priceUsdc) : t('widget.emptyHeroCommunityUse') }}
                  </span>
                </span>

                <span
                  v-if="busyId === row.assetId"
                  class="absolute inset-0 flex items-center justify-center bg-black/45 backdrop-blur-[1px]"
                >
                  <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white" />
                </span>
              </button>
            </div>

            <div v-if="!done" class="flex justify-center py-4">
              <UButton
                :label="t('marketplace.loadMore')"
                color="neutral"
                variant="ghost"
                size="sm"
                :loading="loading"
                @click="fetchPage(false)"
              />
            </div>
          </template>
        </div>
      </section>
    </template>
  </UiModal>

  <MarketplacePurchaseGateModal
    v-if="gateOpen"
    v-model:open="gateOpen"
    :kind="checkoutRow?.kind ?? 'widget'"
    :title="checkoutRow?.title ?? ''"
    :seller="checkoutRow ? authorName(checkoutRow) : ''"
    :price-usdc="checkoutRow?.priceUsdc ?? 0"
    intent="canvas"
    @continue="continueToCheckout"
  />

  <MarketplaceCheckoutModal
    v-if="checkoutOpen"
    v-model:open="checkoutOpen"
    :asset-id="checkoutRow?.assetId ?? null"
    :kind="checkoutRow?.kind ?? 'widget'"
    :title="checkoutRow?.title ?? ''"
    :seller="checkoutRow ? authorName(checkoutRow) : ''"
    :price-usdc="checkoutRow?.priceUsdc ?? 0"
    @purchased="onPurchased"
  />
</template>

<style scoped>
.community-glow {
  position: absolute;
  top: -7rem;
  left: -4rem;
  width: 18rem;
  height: 18rem;
  border-radius: 999px;
  background: color-mix(in oklch, var(--ui-primary) 32%, transparent);
  filter: blur(48px);
  pointer-events: none;
}

.community-glow--end {
  top: auto;
  bottom: -8rem;
  left: auto;
  right: -5rem;
  background: color-mix(in oklch, var(--ui-primary) 18%, transparent);
}

.community-chips {
  scrollbar-width: none;
}

.community-chips::-webkit-scrollbar {
  display: none;
}

/* Phone cards as narrow as a phone allows; a wide modal takes more columns. The
   card, its glass and badges are the shared phone card (main.css → "Phone cards"). */
.community-grid {
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
}

/* The rim is a box-shadow on the phone card, so ring utilities can't draw it. */
.community-card {
  box-shadow: 0 0 0 1px var(--ui-border);
}

.community-card:hover {
  box-shadow:
    0 0 0 1px var(--ui-border-accented),
    0 10px 24px -12px rgb(0 0 0 / 0.45);
}

.community-card--locked {
  box-shadow: 0 0 0 1px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

.community-card--locked:hover {
  box-shadow:
    0 0 0 1px color-mix(in oklch, var(--ui-primary) 70%, transparent),
    0 10px 24px -12px rgb(0 0 0 / 0.45);
}

.community-card:focus-visible {
  box-shadow: 0 0 0 2px var(--ui-primary);
}
</style>
