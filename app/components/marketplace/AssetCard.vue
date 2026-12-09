<script setup lang="ts">
// ONE LISTING, AS A PHONE-SHAPED CARD (9:16) — the Discover mosaic's card.
//
// The listing fills the card edge to edge: the author's cover shot, the widget's own
// picture (fitted over a blurred copy of itself, so a landscape capture isn't cropped
// away) or the widget itself running at phone size, a layout wireframe, a theme's
// swatch. Older kinds with no picture (bots, agents) get generated art and their glyph.
//
// CALM AT REST (2026-12-09). The card always says what it is — title, one line of
// pitch, the creator and how many installed it — on a slim glass. A price badge
// shows only when there is a price; the version, tags, counters and Save / Fork
// join on hover or keyboard focus. A widget with no captured picture no longer runs
// at rest: it shows a quiet card in the theme's colours, and starts only while the
// pointer is on it — one running widget at a time instead of a wall of them.
//
// PRICED cards keep Save / Fork visible. What arrives from the server for an unpaid
// viewer is the locked preview — the pitch, never the product — so those actions
// open the purchase gate instead of installing. `owned` is the server's answer,
// which is why an author browsing their own listing can Save without paying.
import { formatUsdc } from '~/marketplace/usdc'
import { textTileBackground } from '~/utils/community/postVisual'
import { cardStats, compactCount } from '~/marketplace/cardStats'
import { categoryIcon as categoryIconFor, categoryLabelKey } from '~/widgets/categoryStyle'
import {
  ASSET_ICONS,
  SINGLE_TARGET_KINDS,
  type AgentAssetPreview,
  type AssetKind,
  type BotAssetPreview,
  type ScreenAssetPreview,
  type ThemeAssetPreview,
  type WorkspaceAssetPreview
} from '~/marketplace/assetTypes'
import { botNeedsSetup } from '~/marketplace/botAssets'
import { agentNeedsSetup } from '~/marketplace/agentAssets'
import { PROCESSOR_ICON, sourceSummary } from '~/bots/builder'
import type { ProcessorKind } from '~/bots/contract'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

const props = defineProps<{
  row: CatalogueAsset
  /** The catalogue's single busy key (`canvas:<id>` / `library:<id>`). */
  busy: string | null
  /** Parsed previews come from the catalogue's cache — the widget branch mounts a
   *  real runtime, and rebuilding it per render would restart the widget. */
  widgetPreview: WidgetArtifact | null
  /** The legacy kinds' previews. The catalogue shelves widgets only, so it passes
   *  none of these; the listing page and profiles still show older listings. */
  screenPreview?: ScreenAssetPreview | null
  workspacePreview?: WorkspaceAssetPreview | null
  botPreview?: BotAssetPreview | null
  agentPreview?: AgentAssetPreview | null
  themePreview?: ThemeAssetPreview | null
  /** Overrides the line under the title. The widget shelf passes what the widget
   *  connects to — "Widget" under every card on a widgets-only shelf says nothing. */
  subtitle?: string | null
}>()

const emit = defineEmits<{
  open: []
  history: []
  /** Paid + unpaid: ask to buy, remembering which action the viewer wanted. */
  buy: [target: 'canvas' | 'library']
  install: [target: 'canvas' | 'library']
}>()

const { t } = useI18n({ useScope: 'global' })
const directory = useAuthorDirectory()

// ---- Hover: what wakes a widget with no picture ------------------------------
// A short delay, so sweeping the pointer across the shelf boots nothing.
const awake = ref(false)
let wakeTimer: ReturnType<typeof setTimeout> | null = null
function wake() {
  if (wakeTimer) clearTimeout(wakeTimer)
  wakeTimer = setTimeout(() => { awake.value = true; wakeTimer = null }, 250)
}
function sleep() {
  if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null }
  awake.value = false
}
onBeforeUnmount(() => { if (wakeTimer) clearTimeout(wakeTimer) })

// ---- Content -------------------------------------------------------------------

/** True when this card is showing the paywalled preview rather than the asset. */
const locked = computed(() => props.row.priceUsdc > 0 && !props.row.owned)
/** Bots, agents and themes install into exactly one place, so one button. */
const singleTarget = computed(() =>
  (SINGLE_TARGET_KINDS as readonly string[]).includes(props.row.kind)
)
const cover = computed(() => (props.row.cover?.type === 'image' ? props.row.cover : null))

/** A widget preview. The captured screenshot when the publish flow got one — cheap
 *  to draw hundreds of. Falls back to a live, non-interactive render of the widget for
 *  listings published before capture existed (or when it failed), so a card never has
 *  to show a bare placeholder in front of real content. */
const showsWidgetMedia = computed(() => !!props.widgetPreview)
/** The widget's captured picture: not ours to crop, so it is fitted over a blur of itself. */
const widgetPicture = computed(() => props.widgetPreview?.thumbnail || null)

const kindIcon = computed(() => ASSET_ICONS[props.row.kind as AssetKind] ?? 'i-lucide-box')
/** Bots and agents have no picture: the card wears generated art keyed on the listing. */
const generatedArt = computed(() => textTileBackground(props.row.assetId))

// ---- Text --------------------------------------------------------------------

const title = computed(() => props.row.title || t(`marketplace.kinds.${props.row.kind}`))

const authorName = computed(
  () => props.row.authorDisplayName || props.row.authorUsername || t('community.post.unnamed')
)

const tags = computed(() =>
  Array.isArray(props.row.tags)
    ? (props.row.tags as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 4)
    : []
)

function categoryLabel(slug: string): string {
  return t(categoryLabelKey(slug), slug)
}
const categoryIcon = computed(() => categoryIconFor(props.row.category))

/** What the card says it contains, under its title. */
const contents = computed(() => {
  if (props.subtitle) return props.subtitle
  const row = props.row
  if (row.kind === 'bot') {
    return props.botPreview
      ? `${t('marketplace.botContents')} · ${t('marketplace.legacy.every')} ${props.botPreview.schedule}`
      : t('marketplace.botContents')
  }
  if (row.kind === 'agent') {
    return props.agentPreview
      ? t('marketplace.agentContents', { n: props.agentPreview.harnesses?.length ?? 0 })
      : t('marketplace.kinds.agent')
  }
  if (row.kind === 'theme') return t('marketplace.themeContents')
  if (row.kind === 'screen') {
    const n = props.screenPreview?.widgetCount ?? 0
    return t('library.screens.widgetCount', { n }, n)
  }
  if (row.kind === 'workspace') {
    const screens = props.workspacePreview?.screenCount ?? 0
    const widgets = (props.workspacePreview?.screens ?? []).reduce((sum, s) => sum + s.widgetCount, 0)
    return `${t('library.workspaces.screenCount', { n: screens }, screens)} · ${t('library.screens.widgetCount', { n: widgets }, widgets)}`
  }
  return t('community.artifact.widget')
})

function botIcon(bot: BotAssetPreview): string {
  return PROCESSOR_ICON[bot.processor as ProcessorKind] ?? 'i-lucide-bot'
}
function botSource(bot: BotAssetPreview): string {
  return sourceSummary(bot.source)
}

const agentTools = computed(() =>
  (props.agentPreview?.grants ?? []).slice(0, 3).map((g) => t(`marketplace.legacy.grant.${g}`, g))
)

/** The one-line spec a bot / agent card shows instead of a picture. Both are
 *  configuration, and configuration reads better as words than as a thumbnail. */
const specLine = computed(() => {
  if (props.botPreview) return botSource(props.botPreview)
  if (props.agentPreview) {
    return agentTools.value.join(', ') || t('marketplace.legacy.noTools')
  }
  return ''
})

const needsSetup = computed(() => {
  if (props.botPreview) return botNeedsSetup(props.botPreview)
  if (props.agentPreview) return agentNeedsSetup(props.agentPreview)
  return false
})

// ---- Signals -----------------------------------------------------------------

// Zeroes are dropped (see cardStats): "0 installs · 0 forks" makes a new listing look
// rejected rather than new.
const stats = computed(() =>
  cardStats(props.row, (id, value) => t(`marketplace.stats.${id}`, { n: compactCount(value) }, value), 5)
)

const installBusy = computed(
  () => props.busy === `canvas:${props.row.assetId}` || props.busy === `library:${props.row.assetId}`
)

const forkLabel = computed(() => {
  const labels: Record<AssetKind, string> = {
    widget: t('community.artifact.addToCanvas'),
    screen: t('marketplace.addScreen'),
    workspace: t('marketplace.addWorkspace'),
    bot: t('marketplace.addBot'),
    agent: t('marketplace.addAgent'),
    theme: t('marketplace.addTheme')
  }
  return labels[props.row.kind]
})

const saveLabel = computed(() => t('community.artifact.add'))

function openAuthor() {
  directory.openProfile(props.row.authorId ?? undefined, props.row.authorUsername)
}

/** Free / owned installs; paid locked cards open the purchase gate instead. */
function onSave() {
  if (locked.value) emit('buy', 'library')
  else emit('install', 'library')
}

function onFork() {
  const target = singleTarget.value ? 'library' : 'canvas'
  if (locked.value) emit('buy', target)
  else emit('install', target)
}
</script>

<template>
  <article
    class="asset-card phone-card relative aspect-[9/16] w-full min-w-0 overflow-hidden rounded-2xl bg-elevated ring-1 ring-default"
    :class="{ 'asset-card--locked': locked }"
    data-testid="asset-card"
    @pointerenter="wake"
    @pointerleave="sleep"
    @focusin="wake"
    @focusout="sleep"
  >
    <!-- ---- The listing, edge to edge ----------------------------------------
         A locked card shows the author's cover shot if they gave one — a screenshot
         sells the thing without shipping it — and never the asset itself. -->
    <img
      v-if="cover"
      :src="cover.url"
      alt=""
      class="absolute inset-0 size-full object-cover"
      loading="lazy"
    >
    <!-- The widget's captured picture: fitted, on a blur of itself — never cropped. -->
    <template v-else-if="widgetPicture">
      <img
        :src="widgetPicture"
        alt=""
        aria-hidden="true"
        class="phone-backdrop absolute inset-0 size-full object-cover"
        loading="lazy"
      >
      <img
        :src="widgetPicture"
        :alt="widgetPreview!.title"
        class="absolute inset-0 size-full object-contain"
        loading="lazy"
      >
    </template>
    <!-- No capture yet (or it failed): the widget itself, running non-interactively
         at phone size — still a real picture, not a placeholder. -->
    <template v-else-if="showsWidgetMedia">
      <!-- At rest: a quiet card in the theme's colours, never a running widget. -->
      <div
        class="asset-card-still absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center"
        data-testid="asset-card-still"
      >
        <span class="flex size-12 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
          <UIcon :name="categoryIcon" class="size-6 text-primary" />
        </span>
      </div>
      <CommunityWidgetPreview
        v-if="awake"
        :post-id="row.assetId"
        :artifact="widgetPreview!"
        compact
        eager
        class="pointer-events-none absolute inset-0 size-full"
      />
    </template>
    <!-- Screens and workspaces: the layout, which carries no code anyway. -->
    <div v-else-if="screenPreview" class="absolute inset-0 flex items-center p-3">
      <MarketplaceLayoutPreview :boxes="screenPreview.boxes" class="w-full" />
    </div>
    <div v-else-if="workspacePreview" class="absolute inset-0 flex flex-col justify-center gap-1.5 p-3">
      <MarketplaceLayoutPreview
        v-for="(screen, i) in workspacePreview.screens.slice(0, 4)"
        :key="i"
        :boxes="screen.boxes"
        dense
      />
      <div
        v-if="workspacePreview.screens.length > 4"
        class="flex h-6 shrink-0 items-center justify-center rounded-md border border-dashed border-default text-[10px] font-medium text-dimmed"
      >
        +{{ workspacePreview.screens.length - 4 }}
      </div>
    </div>
    <!-- A theme's swatch stays visible even locked: its colours identify it without
         giving the look away. -->
    <span v-else-if="themePreview" class="absolute inset-0 flex flex-col" aria-hidden="true">
      <span
        v-for="(color, i) in themePreview.swatch.slice(0, 6)"
        :key="i"
        class="flex-1"
        :style="{ background: color }"
      />
    </span>
    <!-- No picture at all (bots, agents): generated art and the kind's glyph. -->
    <div
      v-else
      class="absolute inset-0 flex items-center justify-center"
      :style="{ background: generatedArt }"
      data-testid="asset-card-art"
    >
      <span class="asset-card-art-light" aria-hidden="true" />
      <span class="relative flex size-14 items-center justify-center rounded-full bg-white/18 shadow-xl ring-1 ring-white/35 backdrop-blur-sm">
        <UIcon :name="kindIcon" class="size-7 text-white" />
      </span>
    </div>

    <!-- Locked: a wash and a lock over whatever the card drew, so it reads as "behind
         the paywall" rather than as a broken preview. The price is on the badge. -->
    <div
      v-if="locked"
      class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 backdrop-blur-[2px]"
    >
      <span class="flex size-11 items-center justify-center rounded-full bg-black/45 ring-1 ring-white/25 backdrop-blur">
        <UIcon name="i-lucide-lock" class="size-5 text-white" />
      </span>
    </div>

    <!-- The whole card is the way to the listing's own page — the same thing a
         `?market=<id>` link opens, so a card and a shared link never lead anywhere
         different. -->
    <button
      type="button"
      class="absolute inset-0 z-[1] rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      :aria-label="t('marketplace.openListing')"
      @click="emit('open')"
    />

    <!-- ---- Corner badges: the price and the version, always on --------------
         "What does this cost" should never need a hover. -->
    <div class="pointer-events-none absolute inset-x-2 top-2 z-[2] flex items-start justify-between gap-1.5">
      <span
        v-if="locked"
        class="phone-badge phone-badge--primary tabular-nums"
        data-testid="asset-card-price"
      >
        <UIcon name="i-lucide-lock" class="size-2.5" />
        {{ formatUsdc(row.priceUsdc) }}
      </span>
      <span v-else-if="row.priceUsdc > 0" class="phone-badge" data-testid="asset-card-price">
        <UIcon name="i-lucide-check" class="size-2.5" />
        {{ t('marketplace.owned') }}
      </span>
      <!-- Free is the norm: no badge for it, the corner stays clear. -->
      <span v-else aria-hidden="true" />

      <!-- Version + lineage, and the way into the whole history. -->
      <UTooltip :text="t('marketplace.history.open')">
        <button
          type="button"
          class="asset-card-more phone-badge pointer-events-auto tabular-nums"
          :aria-label="t('marketplace.history.open')"
          @click="emit('history')"
        >
          <UIcon name="i-lucide-git-branch" class="size-2.5" />
          v{{ row.version }}<span v-if="row.lineageSize > 1" class="text-white/60">/{{ row.lineageSize }}</span>
        </button>
      </UTooltip>
    </div>

    <!-- ---- The glass: what this listing is, on hover / focus ------------------ -->
    <div
      class="phone-glass pointer-events-none absolute inset-x-2 bottom-2 z-[2] flex flex-col gap-1 rounded-xl p-2.5 text-white"
      data-testid="asset-card-glass"
    >
      <!-- Category, subcategory and tags: the author's own shelving. -->
      <div
        class="asset-card-more flex min-w-0 flex-wrap items-center gap-1"
      >
        <!-- Free still says so — quietly, with the rest of the details. -->
        <span
          v-if="row.priceUsdc <= 0"
          class="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold"
          data-testid="asset-card-free"
        >{{ t('marketplace.free') }}</span>
        <span
          v-if="row.category"
          class="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold capitalize"
        >
          <UIcon :name="categoryIcon" class="size-3 text-white/85" />
          {{ categoryLabel(row.category) }}
        </span>
        <span
          v-if="row.subcategory"
          class="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-white/80"
        >{{ row.subcategory }}</span>
        <span
          v-for="tag in tags"
          :key="tag"
          class="text-[10px] text-white/60"
        >#{{ tag }}</span>
      </div>

      <div class="min-w-0">
        <button
          type="button"
          class="pointer-events-auto line-clamp-2 max-w-full text-left text-[13px] font-semibold leading-4 drop-shadow-sm hover:underline"
          @click="emit('open')"
        >{{ title }}</button>
        <!-- The author's own words: one line of pitch at rest, two on hover. -->
        <p v-if="row.description" class="asset-card-pitch mt-0.5 text-[11px] leading-4 text-white/80">
          {{ row.description }}
        </p>
        <p class="asset-card-more truncate text-[10px] leading-4 text-white/65">{{ contents }}</p>
      </div>

      <!-- Bots and agents have no picture; their spec IS the preview. -->
      <div
        v-if="specLine"
        class="phone-glass-extra flex min-w-0 items-center gap-1.5 rounded-md bg-white/10 px-1.5 py-1"
      >
        <UIcon
          :name="botPreview ? botIcon(botPreview) : (agentPreview?.icon || 'i-lucide-brain-circuit')"
          class="size-3 shrink-0 text-white/85"
          :style="agentPreview?.accent ? { color: agentPreview.accent } : undefined"
        />
        <p class="min-w-0 flex-1 truncate font-mono text-[10px] text-white/80">{{ specLine }}</p>
        <span
          v-if="botPreview || agentPreview"
          class="shrink-0 text-[10px] tabular-nums text-white/60"
        >{{ botPreview ? botPreview.schedule : agentPreview!.cadence }}</span>
      </div>
      <p v-if="needsSetup" class="phone-glass-extra truncate text-[10px] text-amber-300">
        {{ botPreview ? t('marketplace.botNeedsSetup') : t('marketplace.agentNeedsSetup') }}
      </p>

      <!-- ---- Creator + Save / Fork -------------------------------------------
           Attribution with a way to reach the person. On a locked card Save / Fork
           open the purchase gate (with the intended target) instead of installing. -->
      <div class="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          class="pointer-events-auto flex min-w-0 flex-1 items-center gap-1.5 text-left"
          :aria-label="t('marketplace.openAuthor', { name: authorName })"
          @click="openAuthor"
        >
          <UAvatar :src="row.authorAvatarUrl ?? undefined" :alt="authorName" size="3xs" class="ring-1 ring-white/40" />
          <span class="min-w-0 flex-1 truncate text-[11px] font-medium text-white/90 hover:text-white">{{ authorName }}</span>
        </button>

        <span v-if="row.installCount" class="asset-card-rest flex shrink-0 items-center gap-0.5 text-[10px] font-medium tabular-nums text-white/70">
          <UIcon name="i-lucide-download" class="size-3" />
          {{ compactCount(row.installCount) }}
        </span>
        <UTooltip v-if="!singleTarget" :text="saveLabel">
          <UButton
            icon="i-lucide-bookmark"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            class="asset-card-more pointer-events-auto shrink-0 text-white hover:bg-white/20"
            :loading="busy === `library:${row.assetId}`"
            :disabled="!!busy"
            :aria-label="saveLabel"
            @click="onSave"
          />
        </UTooltip>
        <UTooltip :text="forkLabel">
          <UButton
            :icon="singleTarget ? 'i-lucide-bookmark' : 'i-lucide-git-fork'"
            color="primary"
            variant="solid"
            size="3xs"
            square
            class="asset-card-more pointer-events-auto shrink-0"
            :loading="installBusy"
            :disabled="!!busy"
            :aria-label="forkLabel"
            @click="onFork"
          />
        </UTooltip>
      </div>

      <!-- ---- Signals ------------------------------------------------------------
           The counters are live (see useMarketplaceLive): an install anywhere moves
           this number while the shelf is open. -->
      <div
        v-if="stats.length || row.isRemake"
        class="asset-card-more flex min-w-0 items-center gap-2.5 text-[10px] font-medium text-white/75"
      >
        <UTooltip
          v-for="stat in stats"
          :key="stat.id"
          :text="stat.label"
        >
          <span class="pointer-events-auto flex shrink-0 items-center gap-0.5 tabular-nums">
            <UIcon :name="stat.icon" class="size-3" />
            {{ compactCount(stat.value) }}
          </span>
        </UTooltip>
        <span v-if="row.isRemake" class="ml-auto min-w-0 truncate text-white/60">
          {{ t('marketplace.remakeOf', { name: row.originAuthorUsername }) }}
        </span>
      </div>
    </div>
  </article>
</template>

<style scoped>
/* The card, its glass, badges and blurred backdrop are the shared phone card
   (main.css → "Phone cards"). A locked listing wears the primary colour on its rim. */
.asset-card--locked {
  box-shadow: 0 0 0 1px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

.asset-card--locked:hover {
  box-shadow:
    0 0 0 1px color-mix(in oklch, var(--ui-primary) 70%, transparent),
    0 10px 24px -12px rgb(0 0 0 / 0.45);
}

/* A widget with no picture, at rest: the theme's own surface, not generated colour. */
.asset-card-still {
  background:
    radial-gradient(70% 50% at 50% 30%, color-mix(in oklch, var(--ui-primary) 10%, transparent), transparent 70%),
    var(--ui-bg-elevated);
}

/* Rest vs hover. At rest: title, one line of pitch, creator, installs. On hover or
   keyboard focus: the version, tags, the second line, counters and Save / Fork.
   Touch has no hover, so the actions stay reachable there. */
.asset-card-pitch {
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.asset-card-more {
  display: none;
}

@media (hover: hover) {
  .asset-card:hover .asset-card-more,
  .asset-card:focus-within .asset-card-more {
    display: flex;
  }

  .asset-card:hover .asset-card-rest,
  .asset-card:focus-within .asset-card-rest {
    display: none;
  }

  .asset-card:hover .asset-card-pitch,
  .asset-card:focus-within .asset-card-pitch {
    -webkit-line-clamp: 2;
  }
}

@media (hover: none) {
  .asset-card-more {
    display: flex;
  }

  .asset-card-rest {
    display: none;
  }
}

.asset-card-art-light {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(70% 55% at 22% 12%, rgb(255 255 255 / 0.28), transparent 70%),
    radial-gradient(60% 50% at 88% 100%, rgb(0 0 0 / 0.22), transparent 70%);
}
</style>
