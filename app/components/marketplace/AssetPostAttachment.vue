<script setup lang="ts">
// A screen or workspace attached to a community post.
//
// The post carries only the PREVIEW (layout wireframe + counts + the asset id) —
// code never rides the feed. "Add" pulls the runnable payload through the install
// RPC, which is also what counts the download and stamps the copy's provenance, so
// installing from the feed and installing from the Marketplace panel are the same
// operation with the same lineage consequences.
//
// A PRICED listing is advertised here like any other (0104) — likes, comments and
// reactions are the point of giving every listing a post — but Save / Fork open the
// purchase gate first. The wireframe stays visible either way: a layout carries no
// code, so showing it gives nothing away and is exactly the pitch someone is buying.
import { notify } from '~/utils/notify'
import { formatUsdc } from '~/marketplace/usdc'
import { parseAssetPreview, type ScreenAssetPreview, type WorkspaceAssetPreview } from '~/marketplace/assetTypes'

const props = withDefaults(defineProps<{
  /** The post's `kind` — 'screen' or 'workspace'. */
  kind: 'screen' | 'workspace'
  /** The post's artifact jsonb (a preview, with the asset id it came from). */
  artifact: unknown
  installCount?: number
  /** The listing's author, for the checkout's "you're paying …". */
  seller?: string
  /** Stretch to fill an asset-first post modal (flex parent). */
  fill?: boolean
}>(), {
  fill: false
})

const { t } = useI18n({ useScope: 'global' })
const { installOrPrice } = useAssetInstall()
const { userId } = useAuth()
const entitlements = useEntitlements()

const preview = computed(() => parseAssetPreview(props.kind, props.artifact))
const screen = computed(() => (props.kind === 'screen' ? (preview.value as ScreenAssetPreview | null) : null))
const workspace = computed(() =>
  props.kind === 'workspace' ? (preview.value as WorkspaceAssetPreview | null) : null
)
const assetId = computed(() => screen.value?.assetId ?? workspace.value?.assetId ?? null)
const rootId = computed(() => screen.value?.rootId ?? workspace.value?.rootId ?? null)
const priceUsdc = computed(() => screen.value?.priceUsdc ?? workspace.value?.priceUsdc ?? 0)
const priced = computed(() => priceUsdc.value > 0)

/** Bought since this card rendered, here or in another tab. */
const unlockedHere = ref(false)
watch(entitlements.rev, () => {
  if (rootId.value && entitlements.owns(rootId.value)) unlockedHere.value = true
})
const locked = computed(
  () => (screen.value?.locked ?? workspace.value?.locked ?? false) && !unlockedHere.value
)

onMounted(() => entitlements.bind())

const widgetCount = computed(() =>
  screen.value
    ? screen.value.widgetCount
    : (workspace.value?.screens ?? []).reduce((n, s) => n + s.widgetCount, 0)
)

const contents = computed(() => {
  const widgets = t('library.screens.widgetCount', { n: widgetCount.value }, widgetCount.value)
  if (!workspace.value) return widgets
  const screens = workspace.value.screenCount
  return `${t('library.workspaces.screenCount', { n: screens }, screens)} · ${widgets}`
})

const busy = ref<'canvas' | 'library' | null>(null)
const added = ref(false)
const installs = ref(props.installCount ?? 0)
watch(() => props.installCount, (n) => { installs.value = n ?? 0 })

async function install(target: 'canvas' | 'library') {
  if (busy.value || !assetId.value) return
  busy.value = target
  try {
    // A price the card didn't know about (the author repriced while this was on
    // screen) comes back as the purchase gate, not as a failure.
    const { kind, payment } = await installOrPrice(assetId.value, target)
    if (payment) {
      openPurchaseGate(target)
      return
    }
    if (!kind) throw new Error('unavailable')
    installs.value += 1
    if (target === 'library') added.value = true
    notify({
      level: 'success',
      title: target === 'canvas' ? t('community.artifact.deployed') : t('community.artifact.added')
    })
  } catch {
    notify({
      level: 'error',
      title: target === 'canvas' ? t('community.artifact.deployFailed') : t('community.artifact.addFailed')
    })
  } finally {
    busy.value = null
  }
}

const gateOpen = ref(false)
const checkoutOpen = ref(false)
const pendingTarget = ref<'canvas' | 'library'>('canvas')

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
  else void install(target)
}

/** Settled: land it where they asked (Save vs Fork). */
async function onPurchased() {
  unlockedHere.value = true
  if (rootId.value) entitlements.markPaid(rootId.value)
  await install(pendingTarget.value)
}

const historyOpen = ref(false)
</script>

<template>
  <div
    v-if="preview"
    class="overflow-hidden rounded-lg border border-default"
    :class="fill ? 'mt-2 flex min-h-0 flex-1 flex-col' : 'mt-3'"
  >
    <div class="flex shrink-0 items-center gap-2 border-b border-default bg-elevated/40 px-2.5 py-2">
      <UIcon
        :name="props.kind === 'workspace' ? 'i-lucide-layers' : 'i-lucide-layout-dashboard'"
        class="size-4 shrink-0 text-primary"
      />
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-highlighted">
          {{ preview.title || t(`marketplace.kinds.${props.kind}`) }}
        </p>
        <p class="text-[11px] text-dimmed">
          {{ t(`marketplace.kinds.${props.kind}`) }} · {{ contents }}<template v-if="installs"> · {{ t('community.artifact.installs', { n: installs }) }}</template><template v-if="priced"> · <span class="font-medium text-primary">{{ locked ? formatUsdc(priceUsdc) : t('marketplace.owned') }}</span></template>
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <UTooltip v-if="assetId" :text="t('marketplace.history.open')">
          <UButton
            icon="i-lucide-git-branch"
            color="neutral"
            variant="ghost"
            size="3xs"
            :aria-label="t('marketplace.history.open')"
            @click="historyOpen = true"
          />
        </UTooltip>
        <UTooltip :text="props.kind === 'workspace' ? t('marketplace.addWorkspace') : t('marketplace.addScreen')">
          <UButton
            icon="i-lucide-git-fork"
            color="neutral"
            variant="ghost"
            size="3xs"
            :loading="busy === 'canvas'"
            :disabled="!assetId || !!busy"
            :aria-label="props.kind === 'workspace' ? t('marketplace.addWorkspace') : t('marketplace.addScreen')"
            @click="onAction('canvas')"
          />
        </UTooltip>
        <UButton
          :icon="added ? 'i-lucide-check' : 'i-lucide-bookmark'"
          :label="added ? t('community.artifact.addedShort') : t('community.artifact.add')"
          :color="added ? 'neutral' : 'primary'"
          :variant="added ? 'subtle' : locked ? 'solid' : 'soft'"
          size="3xs"
          :loading="busy === 'library'"
          :disabled="!assetId || added || !!busy"
          @click="onAction('library')"
        />
      </div>
    </div>

    <div
      v-if="screen"
      class="p-2"
      :class="fill ? 'flex min-h-0 flex-1 items-center justify-center' : ''"
    >
      <MarketplaceListingPicture v-if="screen.thumbnail" :src="screen.thumbnail" :alt="screen.title" :class="fill ? 'w-full max-w-3xl' : ''" />
      <MarketplaceLayoutPreview v-else :boxes="screen.boxes" :class="fill ? 'w-full max-w-3xl' : ''" />
    </div>
    <!-- A workspace with its publisher's picture shows that; without one, its screens'
         wireframes side by side. -->
    <div
      v-else-if="workspace?.thumbnail"
      class="p-2"
      :class="fill ? 'flex min-h-0 flex-1 items-center justify-center' : ''"
    >
      <MarketplaceListingPicture :src="workspace.thumbnail" :alt="workspace.title" :class="fill ? 'w-full max-w-3xl' : ''" />
    </div>
    <div
      v-else-if="workspace"
      class="flex gap-1.5 p-2"
      :class="fill ? 'min-h-0 flex-1 items-center' : ''"
    >
      <MarketplaceLayoutPreview
        v-for="(s, i) in workspace.screens.slice(0, 5)"
        :key="i"
        :boxes="s.boxes"
        dense
        class="min-w-0 flex-1"
      />
      <div
        v-if="workspace.screens.length > 5"
        class="flex w-10 shrink-0 items-center justify-center rounded-md border border-dashed border-default text-[11px] font-medium text-dimmed"
      >
        +{{ workspace.screens.length - 5 }}
      </div>
    </div>

    <MarketplaceAssetHistory
      v-model:open="historyOpen"
      :asset-id="assetId"
      :kind="props.kind"
      :current-asset-id="assetId"
    />

    <!-- Mounted only for priced listings, so an ordinary card carries no dialog. -->
    <MarketplacePurchaseGateModal
      v-if="priced && assetId"
      v-model:open="gateOpen"
      :kind="props.kind"
      :title="preview?.title ?? ''"
      :seller="props.seller ?? ''"
      :price-usdc="priceUsdc"
      :intent="pendingTarget"
      @continue="continueToCheckout"
    />
    <MarketplaceCheckoutModal
      v-if="priced && assetId"
      v-model:open="checkoutOpen"
      :asset-id="assetId"
      :kind="props.kind"
      :title="preview?.title ?? ''"
      :seller="props.seller ?? ''"
      :price-usdc="priceUsdc"
      @purchased="onPurchased"
    />
  </div>
</template>
