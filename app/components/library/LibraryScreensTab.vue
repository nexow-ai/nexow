<script setup lang="ts">
// The Screens tab of the widgets panel: the screens of this workspace (each savable
// as a reusable configuration) plus the saved-screen library.
//
// A saved screen is a whole dashboard — every widget's code, the groups, the links
// between them and the layout — so adding one back builds a complete new screen
// rather than a pile of widgets. Published entries carry their provenance, and
// publishing one that came from the marketplace threads the lineage automatically.
//
// Every screen is a picture card (LibraryScreenCard): a live shot of the screen,
// retaken in the background after it changes (~/composables/library/useScreenPictures).
// A saved screen wears the picture of the screen it was saved from.
import { notify } from '~/utils/notify'
import type { ScreenLibraryEntry } from '~/widgets/db'
import { detectPayloadConnectors } from '~/composables/marketplace/useAssetPublish'
import { fitListingPicture, screensPicture } from '~/marketplace/layoutPicture'
import { versionPicture, type VersionPicture } from '~/marketplace/versionPicture'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import { useScreenPictures } from '~/composables/library/useScreenPictures'

const { t } = useI18n({ useScope: 'global' })
const { dashboards, activeWorkspace, setActive, addWidget, activeDashboard, renameDashboard } = useDashboards()
const { screenLibrary, saveScreen, renameScreenEntry, removeScreenEntry, stampScreenOrigin } = useScreenLibrary()
const {
  pictureForScreen,
  pictureForEntry,
  isShooting,
  isFreshScreen,
  isFreshEntry,
  isScreenOutdated,
  requestShot,
  backfillEntry
} = useScreenPictures()
const { installScreen } = useAssetInstall()
const { publish, publishing, originFromPublish } = useAssetPublish()
const { savedWallet, requireAccount, originIsMine: isMine, username } = useShareDialog()
const { openAuth } = useAuthModal()
const { screenGridClass, screenShape } = useLibraryLayout()

const busy = ref<string | null>(null)

/** Live screens of the active workspace, with what each one would save. A screen changed
 *  since its picture says so — except the one on the canvas, which is being retaken. */
const liveScreens = computed(() =>
  dashboards.value.map((d) => ({
    id: d.id,
    name: d.name,
    total: d.widgets.length,
    outdated: d.id !== activeDashboard.value?.id && isScreenOutdated(d)
  }))
)

const isEmpty = computed(() => !screenLibrary.value.length && !liveScreens.value.some((s) => s.total > 0))

// Opening the tab on a screen that has no picture yet asks for one now rather than
// after the next edit; saved screens with none get theirs drawn once.
onMounted(() => {
  const active = activeDashboard.value
  if (active && !pictureForScreen(active.id)) requestShot()
})
watch(
  () => screenLibrary.value.map((e) => e.id).join(','),
  () => {
    for (const entry of screenLibrary.value) {
      if (!pictureForEntry(entry.id)) void backfillEntry(entry)
    }
  },
  { immediate: true }
)

async function saveCurrent(dashboardId: string) {
  const dashboard = dashboards.value.find((d) => d.id === dashboardId)
  if (!dashboard || busy.value) return
  busy.value = `save:${dashboardId}`
  try {
    const entry = await saveScreen(dashboard)
    notify(
      entry
        ? { level: 'success', title: t('library.screens.savedAs', { name: dashboard.name }) }
        : { level: 'info', title: t('library.screens.nothingToSave') }
    )
  } finally {
    busy.value = null
  }
}

async function addToCanvas(entry: ScreenLibraryEntry) {
  if (busy.value) return
  busy.value = `add:${entry.id}`
  try {
    const id = await installScreen(entry.screen, { resumeSources: entry.resumeSources })
    notify(
      id
        ? { level: 'success', title: t('library.screens.added', { name: entry.title }) }
        : { level: 'error', title: t('library.screens.addFailed') }
    )
  } finally {
    busy.value = null
  }
}

// ---- Publishing -------------------------------------------------------------

const publishTarget = ref<ScreenLibraryEntry | null>(null)
const publishOpen = ref(false)

// What it looks like: every widget's stored preview in its box (~/marketplace/layoutPicture).
const publishPicture = shallowRef<VersionPicture | null>(null)

function openPublish(entry: ScreenLibraryEntry) {
  if (!requireAccount()) return
  publishTarget.value = entry
  // The card's own picture when it has one, so the listing looks like the card.
  const stored = pictureForEntry(entry.id)
  publishPicture.value = stored ? versionPicture({ stored }) : screensPicture([entry.screen])
  publishOpen.value = true
}

/** True when the parent version is the viewer's own — an update, not a remake. */
const originIsMine = computed(() => isMine(publishTarget.value?.origin))

async function onPublish(meta: ShareMeta) {
  const entry = publishTarget.value
  if (!entry) return
  // What the dialog showed ships with the listing, within the listing's picture budget.
  const thumbnail = await fitListingPicture(await publishPicture.value?.settled())
  const { result, error } = await publish({
    kind: 'screen',
    payload: { kind: 'screen', ...entry.screen, title: entry.title, ...(thumbnail ? { thumbnail } : {}) },
    description: meta.description,
    category: meta.category,
    subcategory: meta.subcategory,
    tags: meta.tags,
    connectors: detectPayloadConnectors([entry.screen]),
    parentAssetId: entry.origin?.assetId ?? null,
    body: meta.body,
    listInMarketplace: meta.listInMarketplace,
    shareToFeed: meta.shareToFeed,
    feedVisibility: meta.feedVisibility,
    royaltyBps: meta.royaltyBps,
    priceUsdc: meta.priceUsdc,
    sellerWallet: meta.sellerWallet,
    media: meta.media
  })
  if (error || !result) {
    if (error === 'notSignedIn') openAuth('email')
    else notify({ level: 'error', title: t(`marketplace.publish.error.${error ?? 'failed'}`, t('marketplace.publish.failed')) })
    return
  }
  // Stamp what we just published so the NEXT publish of this entry continues the
  // chain instead of starting a second lineage of the same thing.
  await stampScreenOrigin(
    entry.id,
    originFromPublish('screen', result, username.value, entry.origin),
    { description: meta.description, category: meta.category, tags: meta.tags }
  )
  publishOpen.value = false
  notify({ level: 'success', title: t('marketplace.publish.published', { version: result.version }) })
}

// Confirm before permanently deleting a saved configuration.
const pendingDelete = ref<ScreenLibraryEntry | null>(null)
async function confirmDelete() {
  if (pendingDelete.value) await removeScreenEntry(pendingDelete.value.id)
}

function subtitleOf(entry: ScreenLibraryEntry): string {
  const widgets = t('library.screens.widgetCount', { n: entry.screen.widgets.length }, entry.screen.widgets.length)
  const links = entry.screen.links.length
    ? ` · ${t('library.screens.linkCount', { n: entry.screen.links.length }, entry.screen.links.length)}`
    : ''
  return `${widgets}${links}`
}
</script>

<template>
  <LibraryWelcomePanel
    v-if="isEmpty"
    icon="i-lucide-layout-dashboard"
    title-key="library.welcome.screens.title"
    body-key="library.welcome.screens.body"
    action-label-key="library.welcome.screens.action"
    hint-key="library.welcome.screens.hint"
    @action="addWidget(activeDashboard?.id)"
  />

  <template v-else>
    <!-- The live screens of this workspace: each can be saved as a configuration. -->
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">
      {{ t('library.screens.onWorkspace', { name: activeWorkspace.name, count: liveScreens.length }) }}
    </div>
    <div :class="screenGridClass">
      <LibraryScreenCard
        v-for="screen in liveScreens"
        :key="screen.id"
        :title="screen.name"
        :picture="pictureForScreen(screen.id)"
        :meta="t('library.screens.widgetCount', { n: screen.total }, screen.total)"
        :current="screen.id === activeDashboard?.id"
        :fresh="isFreshScreen(screen.id)"
        :shooting="isShooting(screen.id)"
        :outdated="screen.outdated"
        :shape="screenShape"
        :open-label="t('library.screens.goToScreen')"
        @open="setActive(screen.id)"
        @rename="renameDashboard(screen.id, $event)"
      >
        <template #actions>
          <UTooltip :text="t('library.screens.save')">
            <UButton
              icon="i-lucide-bookmark-plus"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              :loading="busy === `save:${screen.id}`"
              :disabled="!!busy || !screen.total"
              :aria-label="t('library.screens.save')"
              @click="saveCurrent(screen.id)"
            />
          </UTooltip>
        </template>
      </LibraryScreenCard>
    </div>

    <!-- Saved configurations. -->
    <div class="px-1 pb-1.5 pt-3 text-xs font-medium text-muted">
      {{ t('library.screens.saved', { count: screenLibrary.length }) }}
    </div>
    <LibraryWelcomePanel
      v-if="!screenLibrary.length"
      icon="i-lucide-archive"
      title-key="library.welcome.savedScreens.title"
      body-key="library.welcome.savedScreens.body"
      hint-key="library.welcome.savedScreens.hint"
    />
    <div v-else :class="screenGridClass">
      <LibraryScreenCard
        v-for="entry in screenLibrary"
        :key="entry.id"
        :title="entry.title"
        :picture="pictureForEntry(entry.id)"
        :meta="subtitleOf(entry)"
        :fresh="isFreshEntry(entry.id)"
        :shape="screenShape"
        zoom
        @rename="renameScreenEntry(entry.id, $event)"
      >
        <!-- Where this screen came from, and which published version it is. A
             published entry is the one thing here that is not purely local, so it
             keeps its provenance on the card. -->
        <template v-if="entry.origin" #meta>
          <span class="min-w-0 shrink truncate text-[10px]">
            {{ t('library.screens.origin', { name: entry.origin.originAuthorUsername || entry.origin.authorUsername }) }}
          </span>
          <UTooltip :text="t('library.screens.publishedVersion', { version: entry.origin.version })">
            <span class="shrink-0 rounded bg-white/15 px-1 text-[10px] font-semibold tabular-nums">
              v{{ entry.origin.version }}
            </span>
          </UTooltip>
        </template>
        <template #actions>
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="3xs"
            square
            class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            :aria-label="t('library.screens.delete')"
            @click="pendingDelete = entry"
          />
          <UTooltip :text="t('library.screens.publish')">
            <UButton
              icon="i-lucide-upload"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
              :disabled="!!busy"
              :aria-label="t('library.screens.publish')"
              @click="openPublish(entry)"
            />
          </UTooltip>
          <UTooltip :text="t('library.screens.addToCanvas')">
            <UButton
              icon="i-lucide-plus"
              color="primary"
              variant="soft"
              size="3xs"
              square
              :loading="busy === `add:${entry.id}`"
              :disabled="!!busy"
              :aria-label="t('library.screens.addToCanvas')"
              @click="addToCanvas(entry)"
            />
          </UTooltip>
        </template>
      </LibraryScreenCard>
    </div>
  </template>

  <UiConfirmModal
    :open="!!pendingDelete"
    :title="t('library.screens.deleteTitle')"
    :description="pendingDelete ? t('library.screens.deleteDesc', { title: pendingDelete.title }) : ''"
    :confirm-label="t('library.delete')"
    @update:open="(v) => { if (!v) pendingDelete = null }"
    @confirm="confirmDelete"
  />

  <MarketplaceShareAssetModal
    v-model:open="publishOpen"
    kind="screen"
    :title="publishTarget?.title ?? ''"
    :widget-count="publishTarget?.screen.widgets.length ?? 0"
    :description="publishTarget?.meta?.description"
    :category="publishTarget?.meta?.category"
    :tags="publishTarget?.meta?.tags"
    :origin="publishTarget?.origin ?? null"
    :origin-is-mine="originIsMine"
    :saved-wallet="savedWallet"
    :publishing="publishing"
    :thumbnail="publishPicture?.src.value ?? null"
    :thumbnail-pending="publishPicture?.pending.value ?? false"
    @publish="onPublish"
  />
</template>
