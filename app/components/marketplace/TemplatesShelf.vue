<script setup lang="ts">
// The Marketplace panel's TEMPLATES tab: the official ready-made widgets, a click from
// a copy on the screen in front of you.
//
// It is the phone app's Templates tab on the web — the same registry
// (`widget_templates`, every enabled row with its listing), the same twelve shelves in
// the same order, the same search (see app/marketplace/widgetTemplates.ts). The
// catalogue is a hundred-odd rows read once, so search and shelf filter locally and
// follow the typing; there is no paging.
//
// The chrome is the catalogue's: the same filter deck (search + a rail of colour-coded
// toggle chips — so, as there, no "All" chip: pressing the active shelf lifts it), the
// same ghost cards while it loads, the same animated empty shelf.
//
// The store's two rules hold here: OPENING a card (its page, where the widget runs
// live in a throwaway preview) adds nothing, and INSTALL is the only action that puts
// a template on a screen — after asking which one (MarketplaceInstallTargetModal, the
// screen in front of you preselected). The install itself is the catalogue's Fork:
// `installOrPrice(assetId, 'canvas', { screenId })`, the one install path every
// listing takes. A template is a free listing; should one ever be priced, its page —
// where buying happens — opens instead of an error.
import { onPanelActivated } from '~/composables/ui-chrome/usePanelLife'
import { notify } from '~/utils/notify'
import {
  TEMPLATE_SHELVES,
  filterTemplates,
  templateShelf,
  templateShelfLabelKey,
  type TemplateShelf,
  type WidgetTemplate
} from '~/marketplace/widgetTemplates'
import type { FilterCategory } from '~/components/marketplace/CatalogueFilters.vue'

const { t } = useI18n({ useScope: 'global' })
const { templates, loading, failed, load } = useWidgetTemplates()
const { installOrPrice } = useAssetInstall()
const { openMarketItem } = useMarketplacePanel()

const query = ref('')
const shelf = ref<string | null>(null)

const shelfLabel = (slug: TemplateShelf) => t(templateShelfLabelKey(slug))

const shelfItems = computed<FilterCategory[]>(() =>
  TEMPLATE_SHELVES.map((s) => ({ slug: s.slug, label: shelfLabel(s.slug), icon: s.icon, hue: s.hue }))
)

const shown = computed(() =>
  filterTemplates(templates.value ?? [], {
    shelf: shelf.value as TemplateShelf | null,
    query: query.value,
    shelfLabel
  })
)

const hasFilters = computed(() => !!query.value.trim() || shelf.value !== null)

/** The active filters as liftable chips, for the empty view (MarketplaceEmptyShelf). */
const filterChips = computed(() => {
  const chips: { id: string; label: string; icon: string }[] = []
  const text = query.value.trim()
  if (text) chips.push({ id: 'query', label: `“${text}”`, icon: 'i-lucide-search' })
  if (shelf.value) {
    const slug = shelf.value as TemplateShelf
    chips.push({ id: 'shelf', label: shelfLabel(slug), icon: templateShelf(slug).icon })
  }
  return chips
})

function liftFilter(id: string) {
  if (id === 'query') query.value = ''
  else if (id === 'shelf') shelf.value = null
}

function clearFilters() {
  query.value = ''
  shelf.value = null
}

// Read when the panel is first opened (and done sliding in), not when the stack warms
// it in the background. A catalogue kept from earlier in the session shows at once and
// is re-read underneath.
onPanelActivated(() => void load())

// ---- Covers ---------------------------------------------------------------------

// The pack's own covers, by slug, for a listing published without a picture. They
// ride in the starter catalogue's chunk, which is loaded only when this tab is.
const bundledCovers = ref<Map<string, { cover?: string }>>(new Map())
onMounted(async () => {
  try {
    const { starterCatalog } = await import('~/onboarding/starterPackFiles')
    bundledCovers.value = starterCatalog()
  } catch {
    // Generated art stands in.
  }
})

// ---- The grid ---------------------------------------------------------------------

// Columns follow the PANEL, not the viewport (it is a side panel the user drags).
// Plain ref, not useTemplateRef: the latter breaks mountSuspended in the suite.
const grid = ref<HTMLElement | null>(null)
const { columns } = useGridColumns(grid, { minCardPx: 168, gapPx: 8, max: 6 })
const gridStyle = computed(() => ({ gridTemplateColumns: `repeat(${columns.value}, minmax(0, 1fr))` }))
const ghostCount = computed(() => Math.max(4, columns.value * 3))

// ---- Adding -----------------------------------------------------------------------

/** The template whose screen is being chosen. */
const choosing = ref<WidgetTemplate | null>(null)
const pickerOpen = computed({
  get: () => choosing.value !== null,
  set: (open: boolean) => {
    if (!open && !adding.value) choosing.value = null
  }
})

/** The asset whose copy is being made. One at a time: every other card's button is
 *  disabled until it lands or fails. */
const adding = ref<string | null>(null)

function askInstall(template: WidgetTemplate) {
  if (adding.value) return
  choosing.value = template
}

async function install(screenId: string) {
  const template = choosing.value
  if (!template || adding.value) return
  adding.value = template.assetId
  try {
    const { kind, payment } = await installOrPrice(template.assetId, 'canvas', { screenId })
    if (payment) {
      openMarketItem(template.assetId)
      return
    }
    if (!kind) throw new Error('unavailable')
    notify({
      level: 'success',
      title: t('marketplace.templates.installed', { title: template.title, screen: screenName(screenId) })
    })
  } catch {
    notify({ level: 'error', title: t('marketplace.templates.installFailed', { title: template.title }) })
  } finally {
    adding.value = null
    choosing.value = null
  }
}

const { workspaces } = useDashboards()
function screenName(screenId: string): string {
  for (const w of workspaces.value) {
    const d = w.dashboards.find((x) => x.id === screenId)
    if (d) return d.name
  }
  return ''
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col p-2" data-testid="templates-shelf">
    <MarketplaceCatalogueFilters
      v-model:query="query"
      v-model:category="shelf"
      plain
      :category-items="shelfItems"
      :search-placeholder="t('marketplace.templates.search')"
      @clear="clearFilters"
    />

    <div class="relative min-h-0 flex-1 overflow-y-auto">
      <!-- Loading with nothing to show yet: card-shaped ghosts, so the shelf keeps
           its shape while it fills. -->
      <div
        v-if="templates === null && !failed"
        ref="grid"
        class="grid gap-2 pb-2"
        :style="gridStyle"
        role="status"
        data-testid="templates-loading"
      >
        <span class="sr-only">{{ t('marketplace.templates.loading') }}</span>
        <div
          v-for="i in ghostCount"
          :key="i"
          class="ghost nexow-skeleton overflow-hidden rounded-2xl bg-elevated/50 ring-1 ring-default"
          :style="{ '--i': i - 1 }"
          aria-hidden="true"
        >
          <div class="aspect-[1/0.62] w-full bg-accented/30" />
          <div class="flex flex-col gap-1.5 p-2.5">
            <div class="h-3 w-2/3 rounded bg-accented/60" />
            <div class="h-2 w-16 rounded bg-accented/40" />
            <div class="mt-1 h-6 w-full rounded-md bg-accented/30" />
          </div>
        </div>
      </div>

      <!-- The registry could not be read and there is nothing kept to show. -->
      <div
        v-else-if="templates === null"
        class="flex flex-col items-center gap-3 px-5 py-6 text-center"
        role="alert"
        data-testid="templates-error"
      >
        <MarketplaceEmptyArt kind="widget" :label="t('marketplace.empty.replay')" />
        <div class="flex flex-col items-center gap-1">
          <h3 class="text-sm font-semibold tracking-tight text-highlighted">{{ t('marketplace.templates.loadFailed') }}</h3>
          <p class="max-w-[20rem] text-[11px] leading-4 text-muted">{{ t('marketplace.templates.loadFailedBody') }}</p>
        </div>
        <UButton
          :label="t('marketplace.templates.retry')"
          icon="i-lucide-refresh-cw"
          color="primary"
          variant="soft"
          size="xs"
          :loading="loading"
          :disabled="loading"
          data-action="retry-templates"
          @click="load()"
        />
      </div>

      <!-- Nothing matches: the filters themselves, each liftable — the catalogue's
           own filtered view. -->
      <MarketplaceEmptyShelf
        v-else-if="!shown.length && hasFilters"
        kind="widget"
        filtered
        :chips="filterChips"
        @clear="clearFilters"
        @lift="liftFilter"
      />

      <!-- The registry is empty: nothing to lift and nothing for a visitor to publish. -->
      <div
        v-else-if="!shown.length"
        class="flex flex-col items-center gap-3 px-5 py-6 text-center"
        data-testid="templates-empty"
      >
        <MarketplaceEmptyArt kind="widget" :label="t('marketplace.empty.replay')" />
        <div class="flex flex-col items-center gap-1">
          <h3 class="text-sm font-semibold tracking-tight text-highlighted">{{ t('marketplace.templates.empty') }}</h3>
          <p class="max-w-[20rem] text-[11px] leading-4 text-muted">{{ t('marketplace.templates.emptyBody') }}</p>
        </div>
      </div>

      <div v-else ref="grid" class="grid items-start gap-2 pb-2" :style="gridStyle">
        <MarketplaceTemplateCard
          v-for="template in shown"
          :key="template.slug"
          :template="template"
          :fallback-cover="bundledCovers.get(template.slug)?.cover ?? null"
          :adding="adding === template.assetId"
          :disabled="adding !== null"
          @open="openMarketItem(template.assetId)"
          @add="askInstall(template)"
        />
      </div>
    </div>

    <MarketplaceInstallTargetModal
      v-model:open="pickerOpen"
      :title="choosing?.title ?? ''"
      :busy="adding !== null"
      @confirm="install"
    />
  </div>
</template>

<style scoped>
/* Ghost cards breathe out of phase, which reads as loading rather than as broken
   cards — the catalogue's own recipe. */
.ghost {
  animation: ghost-pulse 1.6s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.14s);
}

@keyframes ghost-pulse {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 0.85;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ghost {
    animation: none;
    opacity: 0.6;
  }
}
</style>
