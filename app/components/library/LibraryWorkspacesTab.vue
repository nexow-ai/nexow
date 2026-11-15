<script setup lang="ts">
// The Workspaces tab of the widgets panel: the live workspaces (each savable whole)
// plus the saved-workspace library.
//
// A saved workspace is several complete screens under one name — the largest unit the
// marketplace ships. Adding one back creates a NEW workspace and switches to it,
// leaving the current one untouched.
//
// Every workspace is a picture card (LibraryScreenCard): a live one shows its screens'
// own pictures as a mosaic (LibraryScreenMosaic; the pictures are retaken in the
// background, ~/composables/library/useScreenPictures), a saved one the mosaic stored
// when it was saved. Publishing ships that picture with the listing.
import { notify } from '~/utils/notify'
import type { WorkspaceLibraryEntry } from '~/widgets/db'
import { detectPayloadConnectors } from '~/composables/marketplace/useAssetPublish'
import { fitListingPicture, screensPicture } from '~/marketplace/layoutPicture'
import { versionPicture, type VersionPicture } from '~/marketplace/versionPicture'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import { useScreenPictures } from '~/composables/library/useScreenPictures'
import { shouldPictureScreen } from '~/widgets/dashboards/screenPictures'

const { t } = useI18n({ useScope: 'global' })
const { workspaces, activeWorkspaceId, setActiveWorkspace, renameWorkspace, addWidget, activeDashboard } = useDashboards()
const {
  workspaceLibrary, saveWorkspace, renameWorkspaceEntry, removeWorkspaceEntry, stampWorkspaceOrigin
} = useWorkspaceLibrary()
const {
  pictureForScreen,
  pictureForWorkspaceEntry,
  isFreshWorkspaceEntry,
  backfillWorkspaceEntry
} = useScreenPictures()
const { installWorkspace } = useAssetInstall()
const { publish, publishing, originFromPublish } = useAssetPublish()
const { savedWallet, requireAccount, originIsMine: isMine, username } = useShareDialog()
const { openAuth } = useAuthModal()
const { screenGridClass, screenShape } = useLibraryLayout()

const busy = ref<string | null>(null)

/** Live workspaces, each with its screens' pictures (the screens that have something on them). */
const liveWorkspaces = computed(() =>
  workspaces.value.map((w) => {
    const pictured = w.dashboards.filter(shouldPictureScreen)
    return {
      id: w.id,
      name: w.name,
      screens: w.dashboards.length,
      widgets: w.dashboards.reduce((n, d) => n + d.widgets.length, 0),
      cells: pictured.map((d) => ({ picture: pictureForScreen(d.id) ?? null, title: d.name })),
      pictured: pictured.length
    }
  })
)

const isEmpty = computed(
  () => !workspaceLibrary.value.length && !liveWorkspaces.value.some((w) => w.widgets > 0)
)

// Saved workspaces with no picture (saved before pictures existed, or installed from the
// marketplace) get one drawn once.
watch(
  () => workspaceLibrary.value.map((e) => e.id).join(','),
  () => {
    for (const entry of workspaceLibrary.value) {
      if (!pictureForWorkspaceEntry(entry.id)) void backfillWorkspaceEntry(entry)
    }
  },
  { immediate: true }
)

async function saveCurrent(workspaceId: string) {
  const workspace = workspaces.value.find((w) => w.id === workspaceId)
  if (!workspace || busy.value) return
  busy.value = `save:${workspaceId}`
  try {
    const entry = await saveWorkspace(workspace)
    notify(
      entry
        ? { level: 'success', title: t('library.workspaces.savedAs', { name: workspace.name }) }
        : { level: 'info', title: t('library.workspaces.nothingToSave') }
    )
  } finally {
    busy.value = null
  }
}

async function addWorkspaceCopy(entry: WorkspaceLibraryEntry) {
  if (busy.value) return
  busy.value = `add:${entry.id}`
  try {
    const id = await installWorkspace(entry)
    notify(
      id
        ? { level: 'success', title: t('library.workspaces.added', { name: entry.title }) }
        : { level: 'error', title: t('library.workspaces.addFailed') }
    )
  } finally {
    busy.value = null
  }
}

// ---- Publishing -------------------------------------------------------------

const publishTarget = ref<WorkspaceLibraryEntry | null>(null)
const publishOpen = ref(false)

// What it looks like: the card's own mosaic when it has one, else every widget's stored
// preview in its box (~/marketplace/layoutPicture). What is shown is what ships.
const publishPicture = shallowRef<VersionPicture | null>(null)

function openPublish(entry: WorkspaceLibraryEntry) {
  if (!requireAccount()) return
  publishTarget.value = entry
  const stored = pictureForWorkspaceEntry(entry.id)
  publishPicture.value = stored ? versionPicture({ stored }) : screensPicture(entry.screens)
  publishOpen.value = true
}

const originIsMine = computed(() => isMine(publishTarget.value?.origin))

const publishWidgetCount = computed(() =>
  (publishTarget.value?.screens ?? []).reduce((n, s) => n + s.widgets.length, 0)
)

async function onPublish(meta: ShareMeta) {
  const entry = publishTarget.value
  if (!entry) return
  const thumbnail = await fitListingPicture(await publishPicture.value?.settled())
  const { result, error } = await publish({
    kind: 'workspace',
    payload: {
      kind: 'workspace',
      title: entry.title,
      ...(entry.icon ? { icon: entry.icon } : {}),
      screens: entry.screens,
      ...(thumbnail ? { thumbnail } : {})
    },
    description: meta.description,
    category: meta.category,
    subcategory: meta.subcategory,
    tags: meta.tags,
    connectors: detectPayloadConnectors(entry.screens),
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
  await stampWorkspaceOrigin(
    entry.id,
    originFromPublish('workspace', result, username.value, entry.origin),
    { description: meta.description, category: meta.category, tags: meta.tags }
  )
  publishOpen.value = false
  notify({ level: 'success', title: t('marketplace.publish.published', { version: result.version }) })
}

const pendingDelete = ref<WorkspaceLibraryEntry | null>(null)
async function confirmDelete() {
  if (pendingDelete.value) await removeWorkspaceEntry(pendingDelete.value.id)
}

function subtitleOf(entry: WorkspaceLibraryEntry): string {
  const screens = t('library.workspaces.screenCount', { n: entry.screens.length }, entry.screens.length)
  const widgets = entry.screens.reduce((n, s) => n + s.widgets.length, 0)
  return `${screens} · ${t('library.screens.widgetCount', { n: widgets }, widgets)}`
}
</script>

<template>
  <LibraryWelcomePanel
    v-if="isEmpty"
    icon="i-lucide-layers"
    title-key="library.welcome.workspaces.title"
    body-key="library.welcome.workspaces.body"
    action-label-key="library.welcome.workspaces.action"
    hint-key="library.welcome.workspaces.hint"
    @action="addWidget(activeDashboard?.id)"
  />

  <template v-else>
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">
      {{ t('library.workspaces.live', { count: liveWorkspaces.length }) }}
    </div>
    <div :class="screenGridClass">
      <LibraryScreenCard
        v-for="workspace in liveWorkspaces"
        :key="workspace.id"
        icon="i-lucide-layers"
        :title="workspace.name"
        :meta="t('library.workspaces.screenCount', { n: workspace.screens }, workspace.screens)"
        :current="workspace.id === activeWorkspaceId"
        :shape="screenShape"
        :open-label="workspace.id === activeWorkspaceId ? undefined : t('library.workspaces.goTo')"
        @open="setActiveWorkspace(workspace.id)"
        @rename="renameWorkspace(workspace.id, $event)"
      >
        <template v-if="workspace.cells.length" #picture>
          <LibraryScreenMosaic :cells="workspace.cells" :total="workspace.pictured" :shape="screenShape" />
        </template>
        <template #actions>
          <UTooltip :text="t('library.workspaces.save')">
            <UButton
              icon="i-lucide-bookmark-plus"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              :loading="busy === `save:${workspace.id}`"
              :disabled="!!busy || !workspace.widgets"
              :aria-label="t('library.workspaces.save')"
              @click="saveCurrent(workspace.id)"
            />
          </UTooltip>
        </template>
      </LibraryScreenCard>
    </div>

    <div class="px-1 pb-1.5 pt-3 text-xs font-medium text-muted">
      {{ t('library.workspaces.saved', { count: workspaceLibrary.length }) }}
    </div>
    <LibraryWelcomePanel
      v-if="!workspaceLibrary.length"
      icon="i-lucide-archive"
      title-key="library.welcome.savedWorkspaces.title"
      body-key="library.welcome.savedWorkspaces.body"
      hint-key="library.welcome.savedWorkspaces.hint"
    />
    <div v-else :class="screenGridClass">
      <LibraryScreenCard
        v-for="entry in workspaceLibrary"
        :key="entry.id"
        icon="i-lucide-layers"
        :title="entry.title"
        :picture="pictureForWorkspaceEntry(entry.id)"
        :meta="subtitleOf(entry)"
        :fresh="isFreshWorkspaceEntry(entry.id)"
        :shape="screenShape"
        zoom
        @rename="renameWorkspaceEntry(entry.id, $event)"
      >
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
            :aria-label="t('library.workspaces.delete')"
            @click="pendingDelete = entry"
          />
          <UTooltip :text="t('library.workspaces.publish')">
            <UButton
              icon="i-lucide-upload"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
              :disabled="!!busy"
              :aria-label="t('library.workspaces.publish')"
              @click="openPublish(entry)"
            />
          </UTooltip>
          <UTooltip :text="t('library.workspaces.add')">
            <UButton
              icon="i-lucide-plus"
              color="primary"
              variant="soft"
              size="3xs"
              square
              :loading="busy === `add:${entry.id}`"
              :disabled="!!busy"
              :aria-label="t('library.workspaces.add')"
              @click="addWorkspaceCopy(entry)"
            />
          </UTooltip>
        </template>
      </LibraryScreenCard>
    </div>
  </template>

  <UiConfirmModal
    :open="!!pendingDelete"
    :title="t('library.workspaces.deleteTitle')"
    :description="pendingDelete ? t('library.workspaces.deleteDesc', { title: pendingDelete.title }) : ''"
    :confirm-label="t('library.delete')"
    @update:open="(v) => { if (!v) pendingDelete = null }"
    @confirm="confirmDelete"
  />

  <MarketplaceShareAssetModal
    v-model:open="publishOpen"
    kind="workspace"
    :title="publishTarget?.title ?? ''"
    :widget-count="publishWidgetCount"
    :screen-count="publishTarget?.screens.length ?? 0"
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
