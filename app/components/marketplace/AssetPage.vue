<script setup lang="ts">
// THE listing page: what `/?market=<asset-id>` opens.
//
// Every other marketplace surface is a card in a list. This is the one place a
// listing gets to be a page — because a link is what travels, and whoever follows
// it usually has no account and no idea what Nexow is. So the page answers, in the
// order a buyer asks:
//
//   what does it LOOK like    the gallery (screenshots, a demo clip) then the live
//                             preview — a widget actually runs here
//   what IS it                title, kind, category · subcategory, description, tags
//   what does it COST         the price, and Save / Fork (paid listings open the
//                             purchase gate before checkout)
//   who MADE it               avatar, name, @handle, their words, a link to them,
//                             and — on a paid listing — the wallet the money goes to
//   can I TRUST it            version, lineage, installs, and the payout address
//                             checkable on a block explorer
//
// It is a full-screen overlay rather than a route so it can open over whatever you
// were doing (the catalogue, the canvas) and close back to it — and so a `?market=`
// link and a card click land on exactly the same thing.
import { notify } from '~/utils/notify'
import {
  ASSET_ICONS,
  SINGLE_TARGET_KINDS,
  isLockedPreview,
  parseAssetPreview,
  videoEmbedUrl,
  type AgentAssetPreview,
  type AssetKind,
  type AssetMedia,
  type BotAssetPreview,
  type ScreenAssetPreview,
  type ThemeAssetPreview,
  type WorkspaceAssetPreview
} from '~/marketplace/assetTypes'
import { absoluteListingPageLink } from '~/deeplink/params'
import { explorerAddressUrl, formatUsdc, shortAddress } from '~/marketplace/usdc'
import { PROVIDERS } from '~/connections'
import type { WidgetArtifact } from '~/types/profileFeed'
import { publishedDocsTree } from '~/widgets/docsPublic'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'

const { t } = useI18n({ useScope: 'global' })
const widgetInstall = useWidgetInstall()
const savedLibrary = useWidgetLibrary()
const { item, loading, missing, refresh, close } = useMarketItem()
const { openMarketItem, marketItemOpening } = useMarketplacePanel()
const { installOrPrice } = useAssetInstall()
const { userId } = useAuth()
const wallet = useSolanaWallet()
const friendsStore = useCommunityFriends()

/** Author is in the viewer's contacts (mutual follow). */
const isAuthorContact = computed(() => {
  const authorId = item.value?.authorId
  if (!authorId || !userId.value || authorId === userId.value) return false
  return friendsStore.friends.value.some((p) => p.id === authorId)
})

watch(
  () => item.value?.authorId,
  (authorId) => {
    if (authorId && userId.value && authorId !== userId.value) {
      void friendsStore.ensureFriendsLoaded()
    }
  },
  { immediate: true }
)

const busy = ref(false)
const gateOpen = ref(false)
const checkoutOpen = ref(false)
const pendingTarget = ref<'canvas' | 'library'>('canvas')
const historyOpen = ref(false)
/** The "what forked from this" sheet. */
const lineageOpen = ref(false)
const treeOpen = ref(false)

// Every listing has a backing post (0103), so the page can host the very same
// reaction bar the feed uses. ReactionBar reads its store from an injection, so the
// page has to PROVIDE one scoped to this listing's post — without this the bar
// renders inert and silently drops every tap.
const postIds = computed(() => (item.value?.postId ? [item.value.postId] : []))
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(postIds))

/** The shape ReactionBar mutates in place (it bumps like_count optimistically). */
const interactionPost = reactive({ id: '', like_count: 0 })
watch(() => item.value?.postId, (postId) => { interactionPost.id = postId ?? '' }, { immediate: true })

/** Follow a link out of the activity feed to another listing. */
function onOpenAsset(assetId: string) {
  if (assetId !== item.value?.assetId) openMarketItem(assetId)
}
/** Index into the gallery. -1 = the live preview tile is selected. */
const shot = ref(-1)
/** Live widget stage: large square by default; the corner control folds it down. */
const previewExpanded = ref(true)
/** Drop the sandbox BEFORE clearing the listing — one click can unmount a runaway
 *  preview even when the rest of close is fighting a saturated main thread. */
const previewMounted = ref(true)

const open = computed(() => !!item.value || loading.value || missing.value)

function closePage() {
  previewMounted.value = false
  close()
}

// ---- "Try it": the widget, full window (CommunityWidgetTryStage) -----------------
// Opened from the page's own button, it closes back to the page. Opened straight
// from a community post (openMarketItem(id, { try: true })), the page never shows:
// closing the stage closes the listing and lands back where the post was.
const tryOpen = ref(false)
const tryFromPost = ref(false)
const tryComments = ref(false)

/** Locked = priced and not bought: the page shows the pitch, never the product. */
const locked = computed(() => !!item.value && item.value.priceUsdc > 0 && !item.value.owned)

const preview = computed(() => (item.value ? parseAssetPreview(item.value.kind, item.value.preview) : null))

// A locked widget has no code to run, so its live-sandbox branch must not mount.
const widgetPreview = computed<WidgetArtifact | null>(() =>
  item.value?.kind === 'widget' && !locked.value && !isLockedPreview(item.value.preview)
    ? ((preview.value as WidgetArtifact | null) ?? null)
    : null
)
watch([item, widgetPreview], ([current, art]) => {
  const request = marketItemOpening.value
  if (!current || !request) return
  marketItemOpening.value = null
  if (!request.try || !art) return
  tryFromPost.value = true
  tryComments.value = request.comments
  tryOpen.value = true
}, { immediate: true })

watch(tryOpen, (isOpen) => {
  if (isOpen || !tryFromPost.value) return
  tryFromPost.value = false
  tryComments.value = false
  closePage()
})

function openTry() {
  tryFromPost.value = false
  tryComments.value = false
  tryOpen.value = true
}

// The widget's docs — on a paid listing too: the docs are the pitch, only the code is locked
// (the server sends a docs-only tree for a locked widget, ~/widgets/docsPublic).
const docsTree = computed(() => (item.value?.kind === 'widget' ? publishedDocsTree(item.value.preview) : null))

const screenPreview = computed(() =>
  item.value?.kind === 'screen' ? ((preview.value as ScreenAssetPreview | null) ?? null) : null
)
const workspacePreview = computed(() =>
  item.value?.kind === 'workspace' ? ((preview.value as WorkspaceAssetPreview | null) ?? null) : null
)
const botPreview = computed(() =>
  item.value?.kind === 'bot' ? ((preview.value as BotAssetPreview | null) ?? null) : null
)
const agentPreview = computed(() =>
  item.value?.kind === 'agent' ? ((preview.value as AgentAssetPreview | null) ?? null) : null
)
const themePreview = computed(() =>
  item.value?.kind === 'theme' ? ((preview.value as ThemeAssetPreview | null) ?? null) : null
)

/** True when there is something to render in the "live preview" tile at all. */
const hasLivePreview = computed(
  () => !!widgetPreview.value || !!screenPreview.value || !!workspacePreview.value || !!themePreview.value
)

watch(() => item.value?.assetId, () => {
  // Prefer the running widget when there is one — screenshots are the fallback
  // strip, not the opening view. Otherwise a listing with a cover shot looked
  // like the live preview was broken.
  shot.value = hasLivePreview.value ? -1 : (item.value?.media.length ? 0 : -1)
  previewExpanded.value = true
  previewMounted.value = true
})

const gallery = computed<AssetMedia[]>(() => item.value?.media ?? [])
const shown = computed<AssetMedia | null>(() => (shot.value >= 0 ? (gallery.value[shot.value] ?? null) : null))
const shownEmbed = computed(() =>
  shown.value?.type === 'video' ? videoEmbedUrl(shown.value.url) : null
)

const tags = computed(() =>
  Array.isArray(item.value?.tags)
    ? (item.value.tags as unknown[]).filter((x): x is string => typeof x === 'string')
    : []
)

const venues = computed(() =>
  (Array.isArray(item.value?.connectors)
    ? (item.value.connectors as unknown[]).filter((x): x is string => typeof x === 'string')
    : []
  ).map((id) => ({ id, name: (PROVIDERS as Record<string, { name?: string }>)[id]?.name ?? id }))
)

const authorName = computed(
  () => item.value?.authorDisplayName || item.value?.authorUsername || t('community.post.unnamed')
)
const authorHandle = computed(() => item.value?.authorUsername ?? '')
const authorLink = computed(() => (authorHandle.value ? `/${encodeURIComponent(authorHandle.value)}` : null))

const isSingleTarget = computed(
  () => !!item.value && (SINGLE_TARGET_KINDS as readonly string[]).includes(item.value.kind)
)

const publishedOn = computed(() => {
  const raw = item.value?.publishedAt
  if (!raw) return ''
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()
})

// ---- Actions -----------------------------------------------------------------

async function install(target: 'canvas' | 'library', screenId?: string) {
  const current = item.value
  if (!current || busy.value) return
  if (!userId.value) {
    notify({ level: 'info', title: t('marketplace.buy.errors.notSignedIn') })
    return
  }
  busy.value = true
  try {
    const { kind: installed, payment } = await installOrPrice(current.assetId, target, screenId ? { screenId } : undefined)
    // The server says this one has to be bought — warning gate, then checkout.
    if (payment) {
      openPurchaseGate(target)
      return
    }
    if (!installed) throw new Error('unavailable')
    const assetId = current.assetId
    notify({
      level: 'success',
      title: installedTitle(installed, target),
      // A copy saved to the Library can go straight on to the device.
      ...(installed === 'widget' && target === 'library'
        ? { actions: [{ label: t('widget.install.menu'), onClick: () => void installSavedCopy(assetId) }] }
        : {})
    })
    await refresh()
  } catch {
    notify({ level: 'error', title: t('marketplace.item.installFailed') })
  } finally {
    busy.value = false
  }
}

async function installSavedCopy(assetId: string): Promise<void> {
  await savedLibrary.loadLibrary()
  const entry = savedLibrary.library.value.find((e) => e.origin?.assetId === assetId)
  if (entry) widgetInstall.start({ entry, title: entry.title })
}

function installedTitle(installed: AssetKind, target: 'canvas' | 'library'): string {
  if (installed === 'bot') return t('marketplace.botAdded')
  if (installed === 'agent') return t('marketplace.agentAdded')
  if (installed === 'theme') return t('marketplace.themeAdded')
  return target === 'canvas' ? t('community.artifact.deployed') : t('community.artifact.added')
}

function openPurchaseGate(target: 'canvas' | 'library' = 'canvas') {
  if (!userId.value) {
    notify({ level: 'info', title: t('marketplace.buy.errors.notSignedIn') })
    return
  }
  pendingTarget.value = target
  gateOpen.value = true
}

function continueToCheckout() {
  gateOpen.value = false
  checkoutOpen.value = true
}

function onAction(target: 'canvas' | 'library') {
  if (locked.value) openPurchaseGate(target)
  // Putting a widget on a screen says WHICH screen first (the store's Install rule);
  // the live preview above runs under a throwaway id and adds nothing.
  else if (target === 'canvas' && item.value?.kind === 'widget') {
    if (!userId.value) {
      notify({ level: 'info', title: t('marketplace.buy.errors.notSignedIn') })
      return
    }
    targetOpen.value = true
  } else void install(target)
}

const targetOpen = ref(false)
async function installOn(screenId: string) {
  await install('canvas', screenId)
  targetOpen.value = false
}

// Coming back from the Phantom app on a phone.
//
// A deep-link payment leaves this browser entirely and returns as a COLD LOAD on
// `/?market=<asset>`, so nothing about "a purchase was in progress" survives except
// the reply in the query string — which the return plugin has already decrypted and
// banked as a receipt. Reopening the checkout is therefore all that is left to do:
// it re-quotes the same order, finds that receipt and settles it. Somebody who has
// just approved a payment must land on the thing they bought, not on a page that
// looks exactly as it did before they paid.
watch(
  () => wallet.linkReturn.value,
  (returned) => {
    if (!returned) return
    // A payment coming back, or trip one of two: a phone that had never linked has to
    // connect before Phantom will sign anything, and `resume` is what says that
    // connection was on its way to a purchase. Anything else belongs to another
    // surface and is left alone.
    const mine = returned.action === 'pay'
      || (returned.action === 'connect' && returned.intent?.resume === 'pay')
    if (!mine) return
    wallet.linkReturn.value = null
    if (returned.error) {
      // A dismissed approval sheet is a normal outcome, not a failure to shout about.
      notify({
        level: returned.error === 'rejected' ? 'info' : 'error',
        title: t(`marketplace.buy.errors.${returned.error}`, t('marketplace.buy.errors.failed'))
      })
      return
    }
    checkoutOpen.value = true
  },
  { immediate: true }
)

/** Settled: land it where they asked (Save vs Fork). */
async function onPurchased() {
  await refresh()
  const target = pendingTarget.value ?? (isSingleTarget.value ? 'library' : 'canvas')
  await install(target)
}

const copied = ref(false)
async function copyLink() {
  const current = item.value
  if (!current || !import.meta.client) return
  // The listing's own page: it previews with its title and docs wherever it is pasted.
  const link = absoluteListingPageLink(current.assetId, window.location.origin)
  try {
    await navigator.clipboard.writeText(link)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1600)
  } catch {
    notify({ level: 'info', title: link })
  }
}

// Escape closes the page. Captured, so it wins over anything beneath it.
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value && !tryOpen.value && !gateOpen.value && !checkoutOpen.value && !historyOpen.value) {
    e.stopPropagation()
    closePage()
  }
}
watch(open, (isOpen) => {
  if (!import.meta.client) return
  if (isOpen) window.addEventListener('keydown', onKey, true)
  else window.removeEventListener('keydown', onKey, true)
}, { immediate: true })
onBeforeUnmount(() => {
  if (import.meta.client) window.removeEventListener('keydown', onKey, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      v-show="!(tryOpen && tryFromPost)"
      class="fixed inset-0 z-[110] flex items-start justify-center overflow-y-auto bg-black/50 p-3 backdrop-blur-sm sm:p-6 lg:items-center"
      @click.self="closePage"
    >
      <!-- Fixed corner radius: a themed radius must never clip the header. With the
           comments column (every listing's backing post) it widens and, beside the
           listing (lg+), fits the viewport so each side scrolls on its own. -->
      <div
        class="my-auto flex w-full max-w-4xl flex-col overflow-hidden rounded-[0.9rem] border border-[color-mix(in_oklch,var(--ui-color-neutral-500)_35%,transparent)] bg-default shadow-2xl"
        :class="item?.postId ? 'lg:max-h-full lg:max-w-6xl' : ''"
      >
        <!-- Header: what it is, and the way out. -->
        <div class="flex shrink-0 items-center gap-2 border-b border-[color-mix(in_oklch,var(--ui-color-neutral-500)_30%,transparent)] px-3 py-2">
          <UIcon
            :name="item ? ASSET_ICONS[item.kind] : 'i-lucide-store'"
            class="size-4 shrink-0 text-primary"
          />
          <p class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">
            {{ item?.title || t('marketplace.item.title') }}
          </p>
          <UTooltip :text="copied ? t('marketplace.item.linkCopied') : t('marketplace.item.copyLink')">
            <UButton
              v-if="item"
              :icon="copied ? 'i-lucide-check' : 'i-lucide-link-2'"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('marketplace.item.copyLink')"
              @click="copyLink"
            />
          </UTooltip>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('common.close')"
            @click="closePage"
          />
        </div>

        <div v-if="loading && !item" class="flex justify-center py-16">
          <UiLoadingSkeleton />
        </div>

        <div v-else-if="missing" class="flex flex-col items-center gap-2 p-12 text-center">
          <UIcon name="i-lucide-package-x" class="size-8 text-dimmed" />
          <p class="text-sm font-medium text-highlighted">{{ t('marketplace.item.missing') }}</p>
          <p class="text-[12px] text-muted">{{ t('marketplace.item.missingHint') }}</p>
        </div>

        <div
          v-else-if="item"
          class="flex min-h-0 flex-1 flex-col lg:flex-row"
          :class="item.postId ? 'lg:min-h-[min(28rem,60vh)]' : ''"
        >
          <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-4">
            <!-- Retracted: the link still opens (someone may own it), and says so. -->
            <div
              v-if="item.unlisted"
              class="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5"
            >
              <UIcon name="i-lucide-eye-off" class="mt-0.5 size-4 shrink-0 text-warning" />
              <p class="min-w-0 text-[11px] leading-4 text-warning">{{ t('marketplace.item.unlisted') }}</p>
            </div>

            <!-- ---- Gallery -------------------------------------------------- -->
            <div v-if="gallery.length || hasLivePreview" class="flex flex-col gap-1.5">
              <div class="relative overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40">
                <!-- A media item, when one is selected. -->
                <template v-if="shown">
                  <img
                    v-if="shown.type === 'image'"
                    :src="shown.url"
                    :alt="shown.caption ?? item.title"
                    class="max-h-[min(36rem,58vh)] w-full bg-black/5 object-contain"
                  >
                  <iframe
                    v-else-if="shownEmbed"
                    :src="shownEmbed"
                    class="aspect-video w-full"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture"
                    allowfullscreen
                    :title="shown.caption ?? item.title"
                  />
                  <!-- eslint-disable-next-line vuejs-accessibility/media-has-caption -->
                  <video
                    v-else
                    :src="shown.url"
                    class="max-h-[min(36rem,58vh)] w-full bg-black object-contain"
                    controls
                    playsinline
                  />
                  <p
                    v-if="shown.caption"
                    class="border-t border-default px-2.5 py-1.5 text-[11px] text-muted"
                  >{{ shown.caption }}</p>
                </template>

                <!-- Otherwise the live preview — a widget really runs here.
                     The stage is a sized PHONE-SHAPED box (9:16, like every widget
                     card); the preview fills it with h-full. Putting the aspect
                     ratio on CommunityWidgetPreview itself
                     fought its own h-full against an unsized parent and collapsed
                     the iframe to zero height (widgets looked like they never
                     loaded). -->
                <template v-else>
                  <div
                    v-if="widgetPreview"
                    class="relative mx-auto w-full transition-[max-width] duration-300 ease-out motion-reduce:transition-none"
                    :class="previewExpanded ? 'max-w-[min(100%,45vh)]' : 'max-w-[min(100%,25vh)]'"
                  >
                    <div class="aspect-[9/16] w-full overflow-hidden rounded-2xl">
                      <CommunityWidgetPreview
                        v-if="previewMounted"
                        :post-id="`${item.assetId}:page`"
                        :artifact="widgetPreview"
                        compact
                        eager
                        :paused="!previewExpanded || tryOpen"
                        class="size-full"
                      />
                    </div>
                    <!-- Under the frame, never over it: a corner control sat on the
                         widget's own top-right button (often its Refresh) and took
                         the click. -->
                    <div class="mt-2 flex items-center justify-center gap-1.5">
                      <UButton
                        icon="i-lucide-play"
                        :label="t('community.tryStage.tryIt')"
                        color="primary"
                        size="sm"
                        class="rounded-full"
                        data-testid="asset-try"
                        @click="openTry"
                      />
                      <UTooltip
                        :text="previewExpanded
                          ? t('marketplace.item.minimizePreview')
                          : t('marketplace.item.expandPreview')"
                      >
                        <UButton
                          :icon="previewExpanded ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
                          color="neutral"
                          variant="ghost"
                          size="sm"
                          square
                          class="rounded-full"
                          :aria-label="previewExpanded
                            ? t('marketplace.item.minimizePreview')
                            : t('marketplace.item.expandPreview')"
                          @click="previewExpanded = !previewExpanded"
                        />
                      </UTooltip>
                    </div>

                  </div>
                  <div v-else-if="screenPreview" class="p-2">
                    <MarketplaceListingPicture v-if="screenPreview.thumbnail" :src="screenPreview.thumbnail" :alt="screenPreview.title" />
                    <MarketplaceLayoutPreview v-else :boxes="screenPreview.boxes" />
                  </div>
                  <div v-else-if="workspacePreview?.thumbnail" class="p-2">
                    <MarketplaceListingPicture :src="workspacePreview.thumbnail" :alt="workspacePreview.title" />
                  </div>
                  <div v-else-if="workspacePreview" class="flex flex-wrap gap-1.5 p-2">
                    <MarketplaceLayoutPreview
                      v-for="(screen, i) in workspacePreview.screens.slice(0, 6)"
                      :key="i"
                      :boxes="screen.boxes"
                      dense
                      class="min-w-[7rem] flex-1"
                    />
                  </div>
                  <div v-else-if="themePreview" class="flex h-32 w-full" aria-hidden="true">
                    <span
                      v-for="(color, i) in themePreview.swatch.slice(0, 4)"
                      :key="i"
                      class="flex-1"
                      :style="{ background: color }"
                    />
                  </div>
                </template>

                <!-- The paywall, stated on the artwork rather than hidden. -->
                <div
                  v-if="locked"
                  class="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded-full bg-default/90 px-2 py-1 text-[10px] font-semibold text-primary shadow-sm backdrop-blur"
                >
                  <UIcon name="i-lucide-lock" class="size-3" />
                  {{ t('marketplace.item.lockedBadge') }}
                </div>
              </div>

              <!-- Thumb strip: the gallery, plus the live preview as its own tile. -->
              <div v-if="gallery.length + (hasLivePreview ? 1 : 0) > 1" class="flex gap-1.5 overflow-x-auto pb-0.5">
                <button
                  v-for="(media, i) in gallery"
                  :key="media.url"
                  type="button"
                  class="h-12 w-20 shrink-0 overflow-hidden rounded-md border transition-colors"
                  :class="shot === i ? 'border-primary' : 'border-default hover:border-accented'"
                  :aria-label="media.caption || t('marketplace.item.shot', { n: i + 1 })"
                  @click="shot = i"
                >
                  <img
                    v-if="media.type === 'image'"
                    :src="media.url"
                    alt=""
                    class="size-full object-cover"
                    loading="lazy"
                  >
                  <span v-else class="flex size-full items-center justify-center bg-elevated/60">
                    <UIcon name="i-lucide-play" class="size-4 text-muted" />
                  </span>
                </button>
                <button
                  v-if="hasLivePreview"
                  type="button"
                  class="flex h-12 w-20 shrink-0 items-center justify-center gap-1 rounded-md border text-[10px] font-medium transition-colors"
                  :class="shot === -1 ? 'border-primary text-primary' : 'border-default text-muted hover:border-accented'"
                  @click="shot = -1"
                >
                  <UIcon name="i-lucide-play-circle" class="size-3.5" />
                  {{ t('marketplace.item.livePreview') }}
                </button>
              </div>
            </div>

            <!-- ---- Identity + price ----------------------------------------- -->
            <div class="flex flex-wrap items-start gap-3">
              <div class="min-w-[14rem] flex-1">
                <h2 class="text-lg font-semibold leading-tight text-highlighted">{{ item.title }}</h2>
                <div class="mt-1 flex flex-wrap items-center gap-1.5">
                  <span class="inline-flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-[10px] font-medium text-muted">
                    <UIcon :name="ASSET_ICONS[item.kind]" class="size-3" />
                    {{ t(`marketplace.kinds.${item.kind}`) }}
                  </span>
                  <span class="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium capitalize text-primary">
                    {{ t(`widget.categories.${item.category}`, item.category) }}
                  </span>
                  <span
                    v-if="item.subcategory"
                    class="rounded-full bg-elevated px-2 py-0.5 text-[10px] font-medium text-muted"
                  >{{ item.subcategory }}</span>
                </div>
              </div>

              <!-- One decision, one button. -->
              <div class="flex shrink-0 flex-col items-end gap-1.5">
                <p class="flex items-center gap-1.5 text-xl font-semibold tabular-nums text-highlighted">
                  <!-- The chain a price settles on belongs next to the price, not
                       three paragraphs down in the payout note. -->
                  <UiSolanaMark v-if="item.priceUsdc > 0" :size="16" />
                  {{ item.priceUsdc > 0 ? formatUsdc(item.priceUsdc) : t('marketplace.free') }}
                </p>
                <div class="flex gap-1.5">
                  <UButton
                    v-if="!isSingleTarget"
                    :label="t('community.artifact.add')"
                    icon="i-lucide-bookmark"
                    color="neutral"
                    variant="soft"
                    size="sm"
                    :loading="busy"
                    :disabled="busy"
                    @click="onAction('library')"
                  />
                  <UButton
                    :label="isSingleTarget ? t('marketplace.item.install') : t('community.artifact.addToCanvas')"
                    :icon="isSingleTarget ? 'i-lucide-bookmark' : 'i-lucide-git-fork'"
                    color="primary"
                    size="sm"
                    :loading="busy"
                    :disabled="busy"
                    @click="onAction(isSingleTarget ? 'library' : 'canvas')"
                  />
                </div>
                <p v-if="item.priceUsdc > 0 && item.owned" class="text-[10px] text-dimmed">
                  {{ t('marketplace.owned') }}
                </p>
              </div>
            </div>

            <!-- ---- Description + tags --------------------------------------- -->
            <p v-if="item.description" class="whitespace-pre-line text-[13px] leading-5 text-muted">
              {{ item.description }}
            </p>

            <!-- ---- Docs: what the widget says about itself. Shown on a paid listing
                 too (the server sends the docs without the code). ------------------ -->
            <section v-if="docsTree" class="flex flex-col gap-1.5" data-testid="asset-docs">
              <h3 class="flex items-center gap-1.5 text-xs font-semibold text-highlighted">
                <UIcon name="i-lucide-book-open" class="size-3.5" />
                {{ t('marketplace.item.docs') }}
              </h3>
              <WidgetsDocsViewer :files="docsTree" />
            </section>

            <div v-if="tags.length" class="flex flex-wrap gap-1">
              <span
                v-for="tag in tags"
                :key="tag"
                class="rounded bg-elevated px-1.5 py-0.5 text-[11px] text-muted"
              >#{{ tag }}</span>
            </div>

            <!-- What it plugs into: the venues its code actually calls. -->
            <div v-if="venues.length" class="flex flex-wrap items-center gap-1.5">
              <span class="text-[11px] text-dimmed">{{ t('marketplace.item.connects') }}</span>
              <span
                v-for="venue in venues"
                :key="venue.id"
                class="inline-flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-[10px] font-medium text-muted"
              >
                <UIcon name="i-lucide-plug" class="size-3" />
                {{ venue.name }}
              </span>
            </div>

            <!-- Bot / agent specs read back — their preview is their whole payload. -->
            <div
              v-if="botPreview || agentPreview"
              class="flex flex-col gap-1 rounded-lg border border-default bg-elevated/30 p-2.5 text-[11px] text-muted"
            >
              <template v-if="botPreview">
                <p><span class="text-dimmed">{{ t('marketplace.item.spec.processor') }}</span> {{ t(`marketplace.legacy.proc.${botPreview.processor}`, botPreview.processor) }}</p>
                <p><span class="text-dimmed">{{ t('marketplace.item.spec.schedule') }}</span> {{ t('marketplace.legacy.every') }} {{ botPreview.schedule }}</p>
              </template>
              <template v-else-if="agentPreview">
                <p><span class="text-dimmed">{{ t('marketplace.item.spec.model') }}</span> {{ (agentPreview.model || 'claude').replace(/^claude-/, '') }}</p>
                <p><span class="text-dimmed">{{ t('marketplace.item.spec.cadence') }}</span> {{ agentPreview.cadence }}</p>
              </template>
            </div>

            <!-- ---- Who made it ---------------------------------------------- -->
            <div class="flex items-start gap-2.5 rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] p-2.5">
              <UAvatar :src="item.authorAvatarUrl ?? undefined" :alt="authorName" size="sm" />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <p class="truncate text-[12px] font-semibold text-highlighted">{{ authorName }}</p>
                  <ULink
                    v-if="authorLink"
                    :to="authorLink"
                    class="truncate text-[11px] text-primary hover:underline"
                  >@{{ authorHandle }}</ULink>
                </div>
                <p v-if="item.authorAbout" class="mt-0.5 line-clamp-2 text-[11px] leading-4 text-muted">
                  {{ item.authorAbout }}
                </p>
                <p v-if="item.isRemake" class="mt-0.5 text-[11px] text-dimmed">
                  {{ t('marketplace.remakeOf', { name: item.originAuthorUsername }) }}
                </p>
                <!-- Same contact chrome as the post modal: mark + private tags. -->
                <div
                  v-if="isAuthorContact && item.authorId"
                  class="mt-1.5 flex flex-wrap items-center gap-1"
                >
                  <UTooltip :text="t('community.friends.contactBadge')">
                    <span
                      class="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-elevated text-muted"
                      :aria-label="t('community.friends.contactBadge')"
                    >
                      <UIcon name="i-lucide-contact-round" class="size-3.5" />
                    </span>
                  </UTooltip>
                  <CommunityFriendTagChips :friend-id="item.authorId" :max="4" />
                </div>
              </div>
              <UButton
                v-if="authorLink"
                :to="authorLink"
                :label="t('marketplace.item.viewCreator')"
                icon="i-lucide-arrow-up-right"
                trailing
                color="neutral"
                variant="soft"
                size="3xs"
                class="shrink-0"
              />
            </div>

            <!-- Where the money goes. On a paid listing this is the load-bearing
                 claim of the whole product, so it is stated with the address and a
                 link to check it on chain. -->
            <div
              v-if="item.priceUsdc > 0 && item.sellerWallet"
              class="flex items-start gap-2 rounded-lg border border-default bg-elevated/30 p-2.5"
            >
              <UiSolanaMark class="mt-1" :size="15" />
              <div class="min-w-0 flex-1 text-[11px] leading-4 text-muted">
                <p>{{ t('marketplace.item.paysTo', { name: authorName }) }}</p>
                <p class="truncate font-mono text-dimmed">{{ shortAddress(item.sellerWallet, 8, 8) }}</p>
              </div>
              <UButton
                :to="explorerAddressUrl(item.sellerWallet, wallet.chain.value.cluster)"
                target="_blank"
                :label="t('marketplace.item.explorer')"
                icon="i-lucide-external-link"
                color="neutral"
                variant="ghost"
                size="3xs"
                class="shrink-0"
              />
            </div>

            <!-- ---- Provenance ----------------------------------------------- -->
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-default pt-2.5 text-[11px] text-dimmed">
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 font-semibold tabular-nums text-muted transition-colors hover:text-highlighted"
                @click="historyOpen = true"
              >
                <UIcon name="i-lucide-git-branch" class="size-3" />
                v{{ item.version }}
                <span v-if="item.lineageSize > 1">/{{ item.lineageSize }}</span>
              </button>
              <!-- Interest and adoption are different signals, and presence is a third
                   kind of fact again — see MarketplaceAssetLiveRow. -->
              <MarketplaceAssetLiveRow :asset-id="item.assetId" />
              <span v-if="publishedOn">{{ t('marketplace.item.published', { date: publishedOn }) }}</span>
            </div>

            <!-- ---- Where this widget came from, and who built on it ---------- -->
            <!-- The strongest thing a listing can say is not how many installed it but
                 that someone took it further. Both facts are lineage-only, so they are
                 absent for kinds that have no lineage rather than shown as zero. -->
            <div
              v-if="item.forkedFromLineageId || item.forkCount || (item.kind === 'widget' && item.lineageId)"
              class="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px]"
            >
              <!-- The widget's whole version tree: every version and fork, back to the
                   original first version (the public registry, 0193). -->
              <button
                v-if="item.kind === 'widget' && item.lineageId"
                type="button"
                class="inline-flex items-center gap-1 font-semibold text-primary transition-opacity hover:opacity-80"
                @click="treeOpen = true"
              >
                <UIcon name="i-lucide-git-fork" class="size-3" />
                {{ t('widget.repoTree.open') }}
              </button>
              <span v-if="item.forkedFromLineageId" class="inline-flex items-center gap-1 text-dimmed">
                <UIcon name="i-lucide-git-fork" class="size-3 text-primary/70" />
                {{ t('marketplace.item.isFork') }}
              </span>
              <button
                v-if="item.forkCount"
                type="button"
                class="inline-flex items-center gap-1 font-semibold text-primary transition-opacity hover:opacity-80"
                @click="lineageOpen = true"
              >
                <UIcon name="i-lucide-git-branch" class="size-3" />
                {{ t('marketplace.item.forkCount', { n: item.forkCount }) }}
              </button>
            </div>

            <!-- ---- What people are saying ------------------------------------ -->
            <!-- Every listing has a backing post (0103), so every listing — free or
                 paid — has the same likes, comments and emoji reactions the feed has.
                 Before, a priced listing had no way to react to it at all. The
                 comments themselves are the column beside (or under) this one. -->
            <div v-if="item.postId" class="border-t border-default pt-2.5">
              <CommunityReactionBar
                :post="interactionPost"
                :comment-count="null"
                size="xs"
                show-chips
              />
            </div>

            <!-- ---- The room -------------------------------------------------- -->
            <!-- Ephemeral: presence, emoji and talk while people are here together.
                 The durable half of "say something" is the reaction bar above and
                 the comments column; this is the part that is only worth anything live. -->
            <MarketplaceAssetLiveRoom :asset-id="item.assetId" class="mt-2.5" />

            <!-- ---- This widget's life ---------------------------------------- -->
            <div v-if="item.lineageId" class="border-t border-default pt-2.5">
              <p class="mb-1 text-[11px] font-semibold text-muted">{{ t('marketplace.item.activity') }}</p>
              <MarketplaceActivityFeed dense :lineage-id="item.lineageId" :limit="12" @open="onOpenAsset" />
            </div>
          </div>

          <!-- The backing post's thread: right of the listing on a wide screen,
               under it on a narrow one. -->
          <CommunityPostCommentsRail v-if="item.postId" :post-id="item.postId" />
        </div>
      </div>
    </div>
  </Teleport>

  <CommunityWidgetTryStage
    v-if="item && widgetPreview"
    v-model:open="tryOpen"
    :title="item.title"
    :artifact="widgetPreview"
    :preview-id="`${item.assetId}:try`"
    :author-name="authorName"
    :author-avatar="item.authorAvatarUrl"
    :post-id="item.postId ?? null"
    :initial-tab="tryComments ? 'comments' : null"
    :dismissible="!gateOpen && !checkoutOpen && !targetOpen"
  >
    <template #actions>
      <UButton
        v-if="!isSingleTarget"
        :label="t('community.artifact.add')"
        icon="i-lucide-bookmark"
        color="neutral"
        variant="outline"
        size="sm"
        class="hidden sm:inline-flex"
        :loading="busy"
        :disabled="busy"
        data-testid="try-save"
        @click="onAction('library')"
      />
      <UButton
        icon="i-lucide-plus"
        :label="t('community.tryStage.addToScreen')"
        color="primary"
        size="sm"
        :loading="busy"
        :disabled="busy"
        data-testid="try-add-to-screen"
        @click="onAction(isSingleTarget ? 'library' : 'canvas')"
      />
    </template>
    <template #details>
      <div class="flex flex-col gap-3 p-4">
        <div class="flex items-center gap-2.5">
          <UAvatar :src="item.authorAvatarUrl ?? undefined" :alt="authorName" size="md" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold text-highlighted">{{ authorName }}</p>
            <p v-if="authorHandle" class="truncate text-xs text-muted">@{{ authorHandle }}</p>
          </div>
          <p class="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums text-highlighted">
            <UiSolanaMark v-if="item.priceUsdc > 0" :size="13" />
            {{ item.priceUsdc > 0 ? formatUsdc(item.priceUsdc) : t('marketplace.free') }}
          </p>
        </div>
        <p v-if="item.description" class="whitespace-pre-line text-sm leading-6 text-muted">{{ item.description }}</p>
        <div v-if="venues.length" class="flex flex-wrap items-center gap-1.5">
          <span class="text-xs text-dimmed">{{ t('marketplace.item.connects') }}</span>
          <span
            v-for="v in venues"
            :key="v.id"
            class="inline-flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-xs font-medium text-muted"
          >{{ v.name }}</span>
        </div>
        <UButton
          :label="t('community.tryStage.fullListing')"
          icon="i-lucide-store"
          color="neutral"
          variant="link"
          size="sm"
          class="-ms-2 w-fit"
          @click="tryFromPost = false; tryOpen = false"
        />
      </div>
    </template>
  </CommunityWidgetTryStage>

  <!-- Mounted unconditionally: a v-if on `item` re-created it whenever the listing
       refreshed, and each new instance loaded the tree again. -->
  <WidgetsRepoTreeSheet
    v-model:open="treeOpen"
    :lineage-id="item?.kind === 'widget' ? item.lineageId ?? null : null"
  />

  <MarketplaceLineageSheet
    v-model:open="lineageOpen"
    :lineage-id="item?.lineageId ?? null"
    :current-asset-id="item?.assetId ?? null"
    @open="onOpenAsset"
  />

  <MarketplaceAssetHistory
    v-model:open="historyOpen"
    :asset-id="item?.assetId ?? null"
    :kind="item?.kind ?? 'widget'"
    :current-asset-id="item?.assetId ?? null"
  />

  <MarketplaceInstallTargetModal
    v-model:open="targetOpen"
    :title="item?.title ?? ''"
    :busy="busy"
    @confirm="installOn"
  />

  <MarketplacePurchaseGateModal
    v-model:open="gateOpen"
    :kind="item?.kind ?? 'widget'"
    :title="item?.title ?? ''"
    :seller="authorName"
    :price-usdc="item?.priceUsdc ?? 0"
    :intent="pendingTarget"
    @continue="continueToCheckout"
  />

  <MarketplaceCheckoutModal
    v-model:open="checkoutOpen"
    :asset-id="item?.assetId ?? null"
    :kind="item?.kind ?? 'widget'"
    :title="item?.title ?? ''"
    :seller="authorName"
    :price-usdc="item?.priceUsdc ?? 0"
    @purchased="onPurchased"
  />
</template>
