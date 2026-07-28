<script setup lang="ts">
// THE share dialog. One dialog for every shareable thing in the app — a widget, a
// screen, a whole workspace, a bot, an agent, a theme — so "how do I share this?"
// has exactly one answer and one shape no matter where you started.
//
// It is organised as three plain questions, in the order people actually ask them:
//
//   1. WHERE does it go?   Always listed in the marketplace; the community feed
//                          announcement is a separate, opt-in act.
//   2. WHAT does it cost?  Free (the default) or a USDC price, paid straight from
//                          the buyer's wallet to yours — no escrow, no cut.
//   3. HOW is it found?    Description, category, tags.
//
// Two things are load-bearing beyond the form. The LINEAGE banner: when this copy
// was installed from someone else, publishing it is a remake, and the dialog says
// whose work it descends from BEFORE anything ships — credit is never a surprise
// discovered afterwards. And the PAYOUT wallet: a price without an address to pay
// is refused server-side, so the dialog makes connecting one part of setting a
// price rather than a separate errand.
//
// Identity, timestamp and version number are NOT collected here — the server stamps
// them from the session (see publish_marketplace_asset).
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import { ASSET_ICONS, type AssetKind, type AssetOrigin } from '~/marketplace/assetTypes'
import { formatUsdc, isSolanaAddress, parsePrice, shortAddress } from '~/marketplace/usdc'

const props = defineProps<{
  open: boolean
  kind: AssetKind
  title: string
  /** Widgets / screens the payload contains, for the summary line. */
  widgetCount: number
  screenCount?: number
  /** Overrides the computed count summary (bots/agents pass their spec sentence). */
  summary?: string
  description?: string
  category?: string
  tags?: string[]
  /** Provenance of the copy being published, when it descends from a published one. */
  origin?: AssetOrigin | null
  /** True when that parent version is the viewer's own (an update, not a remake). */
  originIsMine?: boolean
  publishing?: boolean
  /** Payout address remembered from a previous listing (profiles.payout_wallet). */
  savedWallet?: string | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  publish: [value: {
    description: string
    category: string
    tags: string[]
    body: string
    shareToFeed: boolean
    priceUsdc: number
    sellerWallet: string
  }]
}>()

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()

const description = ref('')
const category = ref('other')
const tagsText = ref('')
const body = ref('')
const shareToFeed = ref(false)
const pricing = ref<'free' | 'paid'>('free')
const priceText = ref('')
const walletText = ref('')

// Refill from the entry each time the dialog opens, so reopening after a cancel
// doesn't show the previous entry's metadata.
watch(
  () => props.open,
  (open) => {
    if (!open) return
    description.value = props.description ?? ''
    category.value = props.category || 'other'
    tagsText.value = (props.tags ?? []).join(', ')
    body.value = ''
    shareToFeed.value = false
    pricing.value = 'free'
    priceText.value = ''
    // Prefer a wallet already connected in this session; fall back to the one the
    // last paid listing used.
    walletText.value = wallet.address.value || props.savedWallet || ''
    // Silent — never opens Phantom's popup for someone who only wants to share.
    void wallet.restore()
  },
  { immediate: true }
)

// A wallet connected while the dialog is open fills the field, unless the author
// has typed a different address on purpose.
watch(wallet.address, (address) => {
  if (address && !walletText.value) walletText.value = address
})

// Widened to plain strings: the select's model is a free string (a payload restored
// from an older publish may carry a category this build no longer lists), and the
// literal union from WIDGET_CATEGORIES would reject it.
const categoryItems = computed<{ value: string; label: string }[]>(() =>
  WIDGET_CATEGORIES.map((c) => ({ value: c as string, label: t(`widget.categories.${c}`, c) }))
)

function tagList(): string[] {
  return [
    ...new Set(
      tagsText.value
        .split(/[,;]/)
        .map((s) => s.trim().toLowerCase().replace(/^#/, ''))
        .filter(Boolean)
    )
  ].slice(0, 8)
}

const summary = computed(() => {
  if (props.summary) return props.summary
  return props.kind === 'workspace'
    ? t('marketplace.publish.summaryWorkspace', {
        screens: props.screenCount ?? 0,
        widgets: props.widgetCount
      })
    : t('marketplace.publish.summaryScreen', { widgets: props.widgetCount })
})

// ---- Where it goes -----------------------------------------------------------

// Kinds with no feed card yet (the feed can only render a widget / screen /
// workspace attachment), and priced listings — whose one-click "Add" in a feed post
// would be the wrong affordance for something that has to be bought. Both mirror
// what publish_marketplace_asset enforces, so the switch never promises a post the
// server will silently skip.
const feedSupportsKind = computed(() => !['bot', 'agent', 'theme'].includes(props.kind))
const isPaid = computed(() => pricing.value === 'paid')
const canShareToFeed = computed(() => feedSupportsKind.value && !isPaid.value)
const feedBlockedReason = computed(() => {
  if (!feedSupportsKind.value) return t('marketplace.publish.feedUnsupported')
  if (isPaid.value) return t('marketplace.publish.feedPaid')
  return ''
})

// ---- Price -------------------------------------------------------------------

const pricingItems = computed(() => [
  { value: 'free', label: t('marketplace.publish.free'), icon: 'i-lucide-gift' },
  { value: 'paid', label: t('marketplace.publish.paid'), icon: 'i-lucide-coins' }
])

/** One-tap prices — most listings are one of these. */
const PRICE_PRESETS = [5, 10, 20, 50]

const price = computed(() => parsePrice(priceText.value))
const priceValid = computed(() => isPaid.value ? price.value !== null && price.value > 0 : true)
const walletValid = computed(() => !isPaid.value || isSolanaAddress(walletText.value))
const canPublish = computed(() => !props.publishing && priceValid.value && walletValid.value)

const priceHint = computed(() =>
  price.value && price.value > 0
    ? t('marketplace.publish.priceHint', { price: formatUsdc(price.value) })
    : t('marketplace.publish.pricePlaceholderHint')
)

async function connectWallet() {
  const address = await wallet.connect()
  if (address) walletText.value = address
}

function onPublish() {
  if (!canPublish.value) return
  emit('publish', {
    description: description.value.trim(),
    category: category.value || 'other',
    tags: tagList(),
    body: body.value.trim(),
    shareToFeed: canShareToFeed.value && shareToFeed.value,
    priceUsdc: isPaid.value ? (price.value ?? 0) : 0,
    sellerWallet: isPaid.value ? walletText.value.trim() : ''
  })
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('marketplace.publish.title', { name: props.title })"
    :description="summary"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <!-- What is being shared, so the dialog is never ambiguous about its subject. -->
        <div class="flex items-center gap-2 rounded-lg border border-default bg-elevated/40 p-2.5">
          <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <UIcon :name="ASSET_ICONS[props.kind]" class="size-4 text-primary" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-[12px] font-semibold text-highlighted">{{ props.title }}</p>
            <p class="truncate text-[11px] text-muted">
              {{ t(`marketplace.kinds.${props.kind}`) }} · {{ summary }}
            </p>
          </div>
        </div>

        <!-- Lineage: what this publication will descend from. -->
        <div
          v-if="props.origin"
          class="flex items-start gap-2 rounded-lg border border-default bg-elevated/50 p-2.5"
        >
          <UIcon name="i-lucide-git-branch" class="mt-0.5 size-4 shrink-0 text-primary" />
          <div class="min-w-0 text-[11px] leading-4 text-muted">
            <template v-if="props.originIsMine">
              <p class="font-medium text-highlighted">
                {{ t('marketplace.publish.updateOf', { version: props.origin.version }) }}
              </p>
              <p>{{ t('marketplace.publish.updateNote') }}</p>
            </template>
            <template v-else>
              <p class="font-medium text-highlighted">
                {{ t('marketplace.publish.remakeOf', {
                  name: props.origin.authorUsername || t('community.post.unnamed'),
                  version: props.origin.version
                }) }}
              </p>
              <p>
                {{ t('marketplace.publish.remakeNote', {
                  origin: props.origin.originAuthorUsername || props.origin.authorUsername
                }) }}
              </p>
            </template>
          </div>
        </div>

        <!-- 1 · Where it goes ------------------------------------------------- -->
        <section class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.whereTitle') }}
          </h3>

          <div class="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
            <UIcon name="i-lucide-store" class="mt-0.5 size-4 shrink-0 text-primary" />
            <div class="min-w-0 flex-1">
              <p class="text-[12px] font-medium text-highlighted">{{ t('marketplace.publish.toMarketplace') }}</p>
              <p class="text-[11px] leading-4 text-muted">{{ t('marketplace.publish.toMarketplaceHint') }}</p>
            </div>
            <UIcon name="i-lucide-check" class="mt-0.5 size-4 shrink-0 text-primary" />
          </div>

          <div class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
            <USwitch
              v-model="shareToFeed"
              size="sm"
              :disabled="!canShareToFeed"
              :label="t('marketplace.publish.shareToFeed')"
              :description="canShareToFeed ? t('marketplace.publish.shareToFeedHint') : feedBlockedReason"
            />
            <UTextarea
              v-if="canShareToFeed && shareToFeed"
              v-model="body"
              :rows="2"
              autoresize
              size="sm"
              :placeholder="t('marketplace.publish.bodyPlaceholder')"
            />
          </div>
        </section>

        <!-- 2 · What it costs ------------------------------------------------- -->
        <section class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.priceTitle') }}
          </h3>

          <!-- Deliberately NOT `fill`: with two items the labels always fit, and
               fill's responsive mode collapses them to icons — "Free" and "Paid"
               are the whole point of this control, so they must always read. -->
          <UiSegmentedControl v-model="pricing" :items="pricingItems" size="sm" />

          <p v-if="!isPaid" class="text-[11px] leading-4 text-muted">
            {{ t('marketplace.publish.freeHint') }}
          </p>

          <div v-else class="flex flex-col gap-2.5 rounded-lg border border-default p-2.5">
            <div class="flex items-center gap-1.5">
              <UInput
                v-model="priceText"
                size="sm"
                type="text"
                inputmode="decimal"
                class="w-28 shrink-0"
                :placeholder="'20'"
                :color="priceText && !priceValid ? 'error' : undefined"
                :aria-label="t('marketplace.publish.priceLabel')"
              >
                <template #trailing>
                  <span class="text-[11px] font-medium text-dimmed">USDC</span>
                </template>
              </UInput>
              <button
                v-for="preset in PRICE_PRESETS"
                :key="preset"
                type="button"
                class="h-7 rounded-full px-2.5 text-[11px] font-medium tabular-nums transition-colors"
                :class="price === preset
                  ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
                  : 'bg-elevated/50 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'"
                @click="priceText = String(preset)"
              >{{ preset }}</button>
            </div>
            <p class="text-[11px] leading-4 text-muted">{{ priceHint }}</p>

            <!-- Where the money lands. A price without this is refused server-side,
                 so it is part of setting a price rather than a separate errand. -->
            <div class="flex flex-col gap-1.5 border-t border-default pt-2.5">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-wallet" class="size-4 shrink-0 text-muted" />
                <span class="text-[11px] font-medium text-muted">{{ t('marketplace.publish.payoutLabel') }}</span>
                <UButton
                  v-if="!wallet.installed.value"
                  :to="wallet.installUrl"
                  target="_blank"
                  :label="t('marketplace.buy.getPhantom')"
                  icon="i-lucide-external-link"
                  color="neutral"
                  variant="ghost"
                  size="3xs"
                  class="ml-auto"
                />
                <UButton
                  v-else
                  :label="t('marketplace.publish.connectWallet')"
                  icon="i-lucide-link"
                  color="primary"
                  variant="soft"
                  size="3xs"
                  class="ml-auto"
                  :loading="wallet.connecting.value"
                  @click="connectWallet"
                />
              </div>
              <UInput
                v-model="walletText"
                size="sm"
                class="font-mono"
                :placeholder="t('marketplace.publish.payoutPlaceholder')"
                :color="walletText && !walletValid ? 'error' : undefined"
                :aria-label="t('marketplace.publish.payoutLabel')"
              />
              <p
                v-if="walletText && !walletValid"
                class="text-[11px] leading-4 text-error"
              >{{ t('marketplace.publish.payoutInvalid') }}</p>
              <p v-else class="text-[11px] leading-4 text-dimmed">
                {{ walletValid && walletText
                  ? t('marketplace.publish.payoutReady', { address: shortAddress(walletText) })
                  : t('marketplace.publish.payoutHint') }}
              </p>
            </div>
          </div>
        </section>

        <!-- 3 · How it is found ----------------------------------------------- -->
        <section class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.detailsTitle') }}
          </h3>
          <UTextarea
            v-model="description"
            :rows="2"
            autoresize
            size="sm"
            :placeholder="t('marketplace.publish.descriptionPlaceholder')"
            :aria-label="t('marketplace.publish.descriptionLabel')"
          />
          <div class="flex items-center gap-2">
            <USelect
              v-model="category"
              :items="categoryItems"
              value-key="value"
              size="sm"
              class="w-40 shrink-0"
              :aria-label="t('marketplace.publish.categoryLabel')"
            />
            <UInput
              v-model="tagsText"
              size="sm"
              class="min-w-0 flex-1"
              :placeholder="t('marketplace.publish.tagsPlaceholder')"
              :aria-label="t('marketplace.publish.tagsLabel')"
            />
          </div>
        </section>

        <p class="text-[11px] leading-4 text-dimmed">
          {{ t(`marketplace.publish.privacy.${props.kind}`, t('marketplace.publish.privacyNote')) }}
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center gap-2">
        <p v-if="isPaid && priceValid" class="min-w-0 flex-1 truncate text-[11px] text-muted">
          {{ t('marketplace.publish.payoutSummary', {
            price: formatUsdc(price ?? 0),
            address: walletValid ? shortAddress(walletText) : '—'
          }) }}
        </p>
        <div class="ml-auto flex shrink-0 gap-2">
          <UButton
            :label="t('common.cancel')"
            color="neutral"
            variant="soft"
            :disabled="props.publishing"
            @click="emit('update:open', false)"
          />
          <UButton
            :label="props.origin ? t('marketplace.publish.publishUpdate') : t('marketplace.publish.publish')"
            icon="i-lucide-share-2"
            color="primary"
            :loading="props.publishing"
            :disabled="!canPublish"
            @click="onPublish"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>
