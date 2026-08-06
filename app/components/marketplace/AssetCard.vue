<script setup lang="ts">
// ONE LISTING, AS A FIXED-SIZE CARD ON A UNIFORM GRID.
//
// The catalogue used to be a single-column list where every listing got the same
// strip of room — a four-colour theme swatch and a live trading widget you are about
// to pay 20 USDC for were given identical space. This card fixes that with content,
// not with size: every card is the same shape, and it always leads with a picture —
// the author's cover shot, the widget's preview, a layout wireframe, a theme's
// swatch — followed by the same facts the listing page opens with (description,
// tags, the full signal row).
//
// PRICED cards are a different card, not a disabled one. What arrives from the server
// for an unpaid viewer is the locked preview — the pitch, never the product — so the
// card leads with the price and a Buy button, and the code it would otherwise run
// simply is not there to run. `owned` is the server's answer, which is why an author
// browsing their own listing gets Add.
import { formatUsdc } from '~/marketplace/usdc'
import { cardStats, compactCount } from '~/marketplace/cardStats'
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
  screenPreview: ScreenAssetPreview | null
  workspacePreview: WorkspaceAssetPreview | null
  botPreview: BotAssetPreview | null
  agentPreview: AgentAssetPreview | null
  themePreview: ThemeAssetPreview | null
}>()

const emit = defineEmits<{
  open: []
  history: []
  buy: []
  install: [target: 'canvas' | 'library']
}>()

const { t } = useI18n({ useScope: 'global' })
const directory = useAuthorDirectory()

// ---- Content -------------------------------------------------------------------

/** True when this card is showing the paywalled preview rather than the asset. */
const locked = computed(() => props.row.priceUsdc > 0 && !props.row.owned)
/** Bots, agents and themes install into exactly one place, so one button. */
const singleTarget = computed(() =>
  (SINGLE_TARGET_KINDS as readonly string[]).includes(props.row.kind)
)
const cover = computed(() => (props.row.cover?.type === 'image' ? props.row.cover : null))

/** A widget preview area. The captured screenshot when the publish flow got one —
 *  cheap to draw hundreds of. Falls back to a live, non-interactive render of the
 *  widget for listings published before capture existed (or when it failed), so a
 *  card never has to show a bare placeholder in front of real content. */
const showsWidgetMedia = computed(() => !!props.widgetPreview)

/** Does this card draw a media band at all? Bots and agents have no picture — their
 *  spec line stands in for one — so their card skips straight to the icon glyph. */
const hasMedia = computed(
  () => !!(cover.value || showsWidgetMedia.value || props.screenPreview || props.workspacePreview || props.themePreview)
)

const kindIcon = computed(() => ASSET_ICONS[props.row.kind as AssetKind] ?? 'i-lucide-box')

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

const CATEGORY_ICONS: Record<string, string> = {
  trading: 'i-lucide-candlestick-chart',
  markets: 'i-lucide-chart-line',
  news: 'i-lucide-newspaper',
  analytics: 'i-lucide-chart-column',
  monitoring: 'i-lucide-activity',
  productivity: 'i-lucide-list-todo',
  data: 'i-lucide-database',
  social: 'i-lucide-users',
  utilities: 'i-lucide-wrench',
  fun: 'i-lucide-sparkles',
  other: 'i-lucide-circle-ellipsis'
}

function categoryLabel(slug: string): string {
  return t(`widget.categories.${slug}`, slug)
}
const categoryIcon = computed(() => CATEGORY_ICONS[props.row.category] ?? 'i-lucide-tag')

/** What the card says it contains, under its title. */
const contents = computed(() => {
  const row = props.row
  if (row.kind === 'bot') {
    return props.botPreview
      ? `${t('marketplace.botContents')} · ${t('bots.every')} ${props.botPreview.schedule}`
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
  (props.agentPreview?.grants ?? []).slice(0, 3).map((g) => t(`agents.toolsCfg.grant.${g}`, g))
)

/** The one-line spec a bot / agent card shows instead of a picture. Both are
 *  configuration, and configuration reads better as words than as a thumbnail. */
const specLine = computed(() => {
  if (props.botPreview) return botSource(props.botPreview)
  if (props.agentPreview) {
    return agentTools.value.join(', ') || t('agents.deployCtl.noTools')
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

const addLabel = computed(() => {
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

function openAuthor() {
  directory.openProfile(props.row.authorId ?? undefined, props.row.authorUsername)
}
</script>

<template>
  <article
    class="group/card relative flex h-full min-w-0 flex-col overflow-hidden rounded-[min(var(--radius-lg),0.75rem)] border bg-default transition-colors"
    :class="locked ? 'border-primary/30 hover:border-primary/50' : 'border-default hover:border-accented'"
  >
    <!-- ---- Media band -------------------------------------------------------
         What a listing looks like, at whatever fidelity the card can afford. A
         locked one shows the author's cover shot if they gave one — a screenshot
         sells the thing without shipping it — and never the asset itself. -->
    <div
      v-if="hasMedia"
      class="relative h-60 shrink-0 overflow-hidden border-b border-default"
    >
      <button
        type="button"
        class="block h-full w-full cursor-pointer text-left"
        :aria-label="t('marketplace.openListing')"
        @click="emit('open')"
      >
        <!-- Author's own screenshot: on a locked card it is the whole pitch. -->
        <img
          v-if="cover"
          :src="cover.url"
          alt=""
          class="h-full w-full object-cover transition-transform duration-300 group-hover/card:scale-[1.02]"
          loading="lazy"
        >
        <!-- The widget's captured screenshot — cheap to draw hundreds of. -->
        <img
          v-else-if="showsWidgetMedia && widgetPreview!.thumbnail"
          :src="widgetPreview!.thumbnail"
          :alt="widgetPreview!.title"
          class="h-full w-full object-cover transition-transform duration-300 group-hover/card:scale-[1.02]"
          loading="lazy"
        >
        <!-- No capture yet (or it failed): the widget itself, running
             non-interactively — still a real picture, not a placeholder. -->
        <CommunityWidgetPreview
          v-else-if="showsWidgetMedia"
          :post-id="row.assetId"
          :artifact="widgetPreview!"
          compact
          class="pointer-events-none h-full w-full"
        />
        <!-- Screens and workspaces: the layout, which carries no code anyway. -->
        <div v-else-if="screenPreview" class="h-full w-full p-1.5">
          <MarketplaceLayoutPreview :boxes="screenPreview.boxes" class="h-full" />
        </div>
        <div v-else-if="workspacePreview" class="flex h-full w-full gap-1 p-1.5">
          <MarketplaceLayoutPreview
            v-for="(screen, i) in workspacePreview.screens.slice(0, 4)"
            :key="i"
            :boxes="screen.boxes"
            dense
            class="min-w-0 flex-1"
          />
          <div
            v-if="workspacePreview.screens.length > 4"
            class="flex w-7 shrink-0 items-center justify-center rounded-md border border-dashed border-default text-[10px] font-medium text-dimmed"
          >
            +{{ workspacePreview.screens.length - 4 }}
          </div>
        </div>
        <!-- A theme's swatch stays visible even locked: four colours identify it
             without giving the look away. -->
        <span v-else-if="themePreview" class="flex h-full w-full" aria-hidden="true">
          <span
            v-for="(color, i) in themePreview.swatch.slice(0, 6)"
            :key="i"
            class="flex-1"
            :style="{ background: color }"
          />
        </span>
      </button>

      <!-- Locked: a wash and a lock over whatever the band drew, so it reads as
           "behind the paywall" rather than as a broken preview. -->
      <div
        v-if="locked"
        class="pointer-events-none absolute inset-0 flex items-center justify-center bg-default/45 backdrop-blur-[2px]"
      >
        <span class="flex items-center gap-1.5 rounded-full bg-default/85 px-2.5 py-1 shadow-sm ring-1 ring-primary/25">
          <UIcon name="i-lucide-lock" class="size-3 text-primary" />
          <span class="text-[11px] font-semibold tabular-nums text-primary">{{ formatUsdc(row.priceUsdc) }}</span>
        </span>
      </div>
    </div>

    <!-- ---- Body -------------------------------------------------------------
         Sized for the words: the picture above is capped, so title + description
         + tags keep a stable block of room instead of losing to a flex split. -->
    <div class="flex min-h-0 flex-1 flex-col gap-1.5 p-2.5">
      <div class="flex min-w-0 shrink-0 items-start gap-1.5">
        <!-- No media band: the kind's glyph stands in, so a picture-less card still
             says at a glance what sort of thing it is. -->
        <span
          v-if="!hasMedia"
          class="mt-px flex size-6 shrink-0 items-center justify-center rounded-md"
          :class="locked ? 'bg-primary/10 text-primary' : 'bg-elevated text-muted'"
        >
          <UIcon :name="locked ? 'i-lucide-lock' : kindIcon" class="size-3.5" />
        </span>

        <div class="min-w-0 flex-1">
          <!-- The title is the way to the listing's own page — the same thing a
               `?market=<id>` link opens, so a card and a shared link never lead
               anywhere different. -->
          <button
            type="button"
            class="block max-w-full truncate text-left text-[13px] font-semibold text-highlighted transition-colors hover:text-primary"
            @click="emit('open')"
          >{{ title }}</button>
          <p class="truncate text-[10px] leading-4 text-dimmed">{{ contents }}</p>
        </div>

        <!-- Price sits on every priced card, owned or not: "what does this cost"
             should never need a click. -->
        <span
          v-if="row.priceUsdc > 0"
          class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
          :class="row.owned ? 'bg-elevated text-muted' : 'bg-primary/10 text-primary'"
        >{{ row.owned ? t('marketplace.owned') : formatUsdc(row.priceUsdc) }}</span>
        <span
          v-else
          class="shrink-0 rounded-full bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-dimmed"
        >{{ t('marketplace.free') }}</span>
      </div>

      <!-- The author's own words — three lines, and never shrink-clamped away. -->
      <p v-if="row.description" class="shrink-0 line-clamp-3 text-xs leading-5 text-muted">
        {{ row.description }}
      </p>

      <!-- Bots and agents have no picture; their spec IS the preview. -->
      <div
        v-if="specLine"
        class="flex min-w-0 items-center gap-1.5 rounded-md bg-elevated/50 px-1.5 py-1"
      >
        <UIcon
          :name="botPreview ? botIcon(botPreview) : (agentPreview?.icon || 'i-lucide-brain-circuit')"
          class="size-3 shrink-0 text-primary"
          :style="agentPreview?.accent ? { color: agentPreview.accent } : undefined"
        />
        <p class="min-w-0 flex-1 truncate font-mono text-[10px] text-muted">{{ specLine }}</p>
        <span
          v-if="botPreview || agentPreview"
          class="shrink-0 text-[10px] tabular-nums text-dimmed"
        >{{ botPreview ? botPreview.schedule : agentPreview!.cadence }}</span>
      </div>
      <p v-if="needsSetup" class="truncate text-[10px] text-warning">
        {{ botPreview ? t('marketplace.botNeedsSetup') : t('marketplace.agentNeedsSetup') }}
      </p>

      <!-- Category, subcategory and tags: the author's own shelving. -->
      <div v-if="row.category || row.subcategory || tags.length" class="flex min-w-0 shrink-0 flex-wrap items-center gap-1">
        <span
          v-if="row.category"
          class="inline-flex items-center gap-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium capitalize text-primary"
        >
          <UIcon :name="categoryIcon" class="size-2.5" />
          {{ categoryLabel(row.category) }}
        </span>
        <span
          v-if="row.subcategory"
          class="rounded-full bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-muted"
        >{{ row.subcategory }}</span>
        <span
          v-for="tag in tags"
          :key="tag"
          class="rounded bg-elevated px-1 py-0.5 text-[10px] text-dimmed"
        >#{{ tag }}</span>
      </div>

      <!-- ---- Creator ------------------------------------------------------
           Attribution with a way to reach the person: the handle opens their
           profile, and a remake says whose work it descends from. -->
      <div class="mt-auto flex min-w-0 items-center gap-1.5 pt-0.5">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          :aria-label="t('marketplace.openAuthor', { name: authorName })"
          @click="openAuthor"
        >
          <UAvatar :src="row.authorAvatarUrl ?? undefined" :alt="authorName" size="3xs" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[10px] font-medium leading-3.5 text-muted transition-colors hover:text-highlighted">
              {{ authorName }}
            </span>
            <span
              v-if="row.authorUsername && row.authorDisplayName"
              class="block truncate text-[10px] leading-3.5 text-dimmed"
            >@{{ row.authorUsername }}</span>
          </span>
        </button>

        <!-- Version + lineage, and the way into the whole history. -->
        <button
          type="button"
          class="flex shrink-0 items-center gap-0.5 rounded-full bg-elevated px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted transition-colors hover:text-highlighted"
          :aria-label="t('marketplace.history.open')"
          :title="t('marketplace.history.open')"
          @click="emit('history')"
        >
          <UIcon name="i-lucide-git-branch" class="size-2.5" />
          v{{ row.version }}<span v-if="row.lineageSize > 1" class="text-dimmed">/{{ row.lineageSize }}</span>
        </button>
      </div>

      <p v-if="row.isRemake" class="truncate text-[10px] text-dimmed">
        {{ t('marketplace.remakeOf', { name: row.originAuthorUsername }) }}
      </p>

      <!-- ---- Signals + actions -------------------------------------------
           The counters are live (see useMarketplaceLive): an install anywhere
           moves this number while the shelf is open. -->
      <div class="flex min-w-0 items-center gap-1.5">
        <div v-if="stats.length" class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span
            v-for="stat in stats"
            :key="stat.id"
            class="flex shrink-0 items-center gap-0.5 text-[10px] tabular-nums text-dimmed"
            :title="stat.label"
          >
            <UIcon :name="stat.icon" class="size-2.5" />
            {{ compactCount(stat.value) }}
          </span>
        </div>
        <span v-else class="min-w-0 flex-1" />

        <!-- Buy REPLACES the add actions until it is paid for. There is no
             disabled Add here: an action you cannot take should not be drawn. -->
        <UButton
          v-if="locked"
          :label="t('marketplace.buyFor', { price: formatUsdc(row.priceUsdc) })"
          icon="i-lucide-coins"
          color="primary"
          variant="solid"
          size="3xs"
          class="shrink-0"
          :disabled="!!busy"
          @click="emit('buy')"
        />
        <template v-else>
          <UTooltip v-if="!singleTarget" :text="t('community.artifact.add')">
            <UButton
              icon="i-lucide-library"
              color="neutral"
              variant="soft"
              size="3xs"
              square
              class="shrink-0"
              :loading="busy === `library:${row.assetId}`"
              :disabled="!!busy"
              :aria-label="t('community.artifact.add')"
              @click="emit('install', 'library')"
            />
          </UTooltip>
          <UTooltip :text="addLabel">
            <UButton
              icon="i-lucide-plus"
              color="primary"
              variant="soft"
              size="3xs"
              square
              class="shrink-0"
              :loading="installBusy"
              :disabled="!!busy"
              :aria-label="addLabel"
              @click="emit('install', singleTarget ? 'library' : 'canvas')"
            />
          </UTooltip>
        </template>
      </div>
    </div>
  </article>
</template>
