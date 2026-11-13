<script setup lang="ts">
// The Workspaces tab of the widgets panel: the live workspaces (each savable whole)
// plus the saved-workspace library.
//
// A saved workspace is several complete screens under one name — the largest unit the
// marketplace ships. Adding one back creates a NEW workspace and switches to it,
// leaving the current one untouched.
import { notify } from '~/utils/notify'
import type { WorkspaceLibraryEntry } from '~/widgets/db'
import { screenBoxes } from '~/marketplace/assetTypes'
import { detectPayloadConnectors } from '~/composables/marketplace/useAssetPublish'
import { screensPicture } from '~/marketplace/layoutPicture'
import type { VersionPicture } from '~/marketplace/versionPicture'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'

const { t } = useI18n({ useScope: 'global' })
const { workspaces, activeWorkspaceId, setActiveWorkspace, addWidget, activeDashboard } = useDashboards()
const {
  workspaceLibrary, saveWorkspace, renameWorkspaceEntry, removeWorkspaceEntry, stampWorkspaceOrigin
} = useWorkspaceLibrary()
const { installWorkspace } = useAssetInstall()
const { publish, publishing, originFromPublish } = useAssetPublish()
const { savedWallet, requireAccount, originIsMine: isMine, username } = useShareDialog()
const { openAuth } = useAuthModal()
const { layout, gridClass } = useLibraryLayout()

const busy = ref<string | null>(null)

const liveWorkspaces = computed(() =>
  workspaces.value.map((w) => ({
    id: w.id,
    name: w.name,
    screens: w.dashboards.length,
    widgets: w.dashboards.reduce((n, d) => n + d.widgets.length, 0)
  }))
)

const isEmpty = computed(
  () => !workspaceLibrary.value.length && !liveWorkspaces.value.some((w) => w.widgets > 0)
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

// What it looks like: every widget's stored preview in its box (~/marketplace/layoutPicture).
const publishPicture = shallowRef<VersionPicture | null>(null)

function openPublish(entry: WorkspaceLibraryEntry) {
  if (!requireAccount()) return
  publishTarget.value = entry
  publishPicture.value = screensPicture(entry.screens)
  publishOpen.value = true
}

const originIsMine = computed(() => isMine(publishTarget.value?.origin))

const publishWidgetCount = computed(() =>
  (publishTarget.value?.screens ?? []).reduce((n, s) => n + s.widgets.length, 0)
)

async function onPublish(meta: ShareMeta) {
  const entry = publishTarget.value
  if (!entry) return
  const { result, error } = await publish({
    kind: 'workspace',
    payload: {
      kind: 'workspace',
      title: entry.title,
      ...(entry.icon ? { icon: entry.icon } : {}),
      screens: entry.screens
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

/** The wireframe the 28px box shows: the workspace's first screen, or nothing at
 *  all for an entry saved with none (the preview draws its own empty state). */
function firstScreenBoxes(entry: WorkspaceLibraryEntry) {
  const first = entry.screens[0]
  return first ? screenBoxes(first) : []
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
    <div :class="gridClass">
      <LibraryRow
        v-for="workspace in liveWorkspaces"
        :key="workspace.id"
        :draggable="false"
        :layout="layout"
        icon="i-lucide-layers"
        :title="workspace.name"
        :meta="t('library.workspaces.screenCount', { n: workspace.screens }, workspace.screens)"
      >
        <template #actions>
          <UButton
            v-if="workspace.id !== activeWorkspaceId"
            icon="i-lucide-crosshair"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            :aria-label="t('library.workspaces.goTo')"
            @click="setActiveWorkspace(workspace.id)"
          />
          <UTooltip :text="t('library.workspaces.save')">
            <UButton
              icon="i-lucide-bookmark-plus"
              color="neutral"
              variant="soft"
              size="3xs"
              square
              :loading="busy === `save:${workspace.id}`"
              :disabled="!!busy || !workspace.widgets"
              :aria-label="t('library.workspaces.save')"
              @click="saveCurrent(workspace.id)"
            />
          </UTooltip>
        </template>
      </LibraryRow>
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
    <div v-else :class="gridClass">
      <LibraryRow
        v-for="entry in workspaceLibrary"
        :key="entry.id"
        :draggable="false"
        :layout="layout"
        icon="i-lucide-layers"
        :title="entry.title"
        :meta="subtitleOf(entry)"
        @rename="renameWorkspaceEntry(entry.id, $event)"
      >
        <!-- The 28px box has room for one wireframe — the first screen, enough to
             say "this is the one with the wide chart on top". A card banner uses
             the same wireframe at full size. The popover it opens shows the whole
             set (see LibraryWorkspacePreview). -->
        <template #thumb>
          <MarketplaceLayoutPreview :boxes="firstScreenBoxes(entry)" :dense="layout === 'row'" class="rounded-none border-0 bg-transparent" />
        </template>
        <template #preview>
          <LibraryWorkspacePreview :screens="entry.screens" />
        </template>
        <template v-if="entry.origin" #meta>
          <span class="min-w-0 shrink truncate text-[11px] text-dimmed">
            {{ t('library.screens.origin', { name: entry.origin.originAuthorUsername || entry.origin.authorUsername }) }}
          </span>
          <UTooltip :text="t('library.screens.publishedVersion', { version: entry.origin.version })">
            <span class="shrink-0 rounded bg-elevated px-1 text-[10px] font-semibold tabular-nums text-muted">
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
      </LibraryRow>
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
