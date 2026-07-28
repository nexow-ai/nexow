<script setup lang="ts">
// The Screens tab of the widgets panel: the screens of this workspace (each savable
// as a reusable configuration) plus the saved-screen library.
//
// A saved screen is a whole dashboard — every widget's code, the groups, the links
// between them and the layout — so adding one back builds a complete new screen
// rather than a pile of widgets. Published entries carry their provenance, and
// publishing one that came from the marketplace threads the lineage automatically.
import { notify } from '~/utils/notify'
import type { ScreenLibraryEntry } from '~/widgets/db'
import { screenBoxes } from '~/marketplace/assetTypes'
import { detectPayloadConnectors } from '~/composables/marketplace/useAssetPublish'

const { t } = useI18n({ useScope: 'global' })
const { dashboards, activeWorkspace, setActive, addWidget, activeDashboard } = useDashboards()
const { screenLibrary, saveScreen, renameScreenEntry, removeScreenEntry, stampScreenOrigin } = useScreenLibrary()
const { installScreen } = useAssetInstall()
const { publish, publishing, originFromPublish } = useAssetPublish()
const { userId, profile, isAuthenticated } = useAuth()
const { openAuth } = useAuthModal()

const busy = ref<string | null>(null)

/** Live screens of the active workspace, with what each one would save. */
const liveScreens = computed(() =>
  dashboards.value.map((d) => ({
    id: d.id,
    name: d.name,
    widgets: d.widgets.filter((w) => !w.groupId).length + (d.groups?.length ?? 0),
    total: d.widgets.length
  }))
)

const isEmpty = computed(() => !screenLibrary.value.length && !liveScreens.value.some((s) => s.total > 0))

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
    const id = await installScreen(entry.screen)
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

function openPublish(entry: ScreenLibraryEntry) {
  if (!userId.value) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!isAuthenticated.value) openAuth('email')
    return
  }
  publishTarget.value = entry
  publishOpen.value = true
}

/** True when the parent version is the viewer's own — an update, not a remake. */
const originIsMine = computed(() => {
  const origin = publishTarget.value?.origin
  return !!origin && !!userId.value && origin.authorId === userId.value
})

async function onPublish(meta: {
  description: string
  category: string
  tags: string[]
  body: string
  shareToFeed: boolean
}) {
  const entry = publishTarget.value
  if (!entry) return
  const { result, error } = await publish({
    kind: 'screen',
    payload: { kind: 'screen', ...entry.screen, title: entry.title },
    description: meta.description,
    category: meta.category,
    tags: meta.tags,
    connectors: detectPayloadConnectors([entry.screen]),
    parentAssetId: entry.origin?.assetId ?? null,
    body: meta.body,
    shareToFeed: meta.shareToFeed
  })
  if (error || !result) {
    if (error === 'notSignedIn') openAuth('email')
    else notify({ level: 'error', title: t('marketplace.publish.failed') })
    return
  }
  // Stamp what we just published so the NEXT publish of this entry continues the
  // chain instead of starting a second lineage of the same thing.
  await stampScreenOrigin(
    entry.id,
    originFromPublish('screen', result, profile.value?.username ?? '', entry.origin),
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
    <div class="flex flex-col gap-1">
      <LibraryRow
        v-for="screen in liveScreens"
        :key="screen.id"
        :draggable="false"
        :title="screen.name"
        :subtitle="t('library.screens.widgetCount', { n: screen.total }, screen.total)"
      >
        <template #actions>
          <UButton
            icon="i-lucide-crosshair"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="opacity-0 transition-opacity group-hover:opacity-100"
            :aria-label="t('library.screens.goToScreen')"
            @click="setActive(screen.id)"
          />
          <UTooltip :text="t('library.screens.save')">
            <UButton
              icon="i-lucide-bookmark-plus"
              color="neutral"
              variant="soft"
              size="xs"
              square
              :loading="busy === `save:${screen.id}`"
              :disabled="!!busy || !screen.total"
              :aria-label="t('library.screens.save')"
              @click="saveCurrent(screen.id)"
            />
          </UTooltip>
        </template>
      </LibraryRow>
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
    <div v-else class="flex flex-col gap-2">
      <div
        v-for="entry in screenLibrary"
        :key="entry.id"
        class="overflow-hidden rounded-lg border border-default"
      >
        <MarketplaceLayoutPreview :boxes="screenBoxes(entry.screen)" class="border-0 border-b border-default" />
        <div class="p-2">
          <LibraryRow
            :draggable="false"
            :title="entry.title"
            :subtitle="subtitleOf(entry)"
            class="!border-0 !px-0 !py-0"
            @rename="renameScreenEntry(entry.id, $event)"
          >
            <template #actions>
              <UTooltip v-if="entry.origin" :text="t('library.screens.publishedVersion', { version: entry.origin.version })">
                <span class="rounded-full bg-elevated px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted">
                  v{{ entry.origin.version }}
                </span>
              </UTooltip>
              <UButton
                icon="i-lucide-trash-2"
                color="error"
                variant="ghost"
                size="xs"
                square
                class="opacity-0 transition-opacity group-hover:opacity-100"
                :aria-label="t('library.screens.delete')"
                @click="pendingDelete = entry"
              />
              <UTooltip :text="t('library.screens.publish')">
                <UButton
                  icon="i-lucide-upload"
                  color="neutral"
                  variant="soft"
                  size="xs"
                  square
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
                  size="xs"
                  square
                  :loading="busy === `add:${entry.id}`"
                  :disabled="!!busy"
                  :aria-label="t('library.screens.addToCanvas')"
                  @click="addToCanvas(entry)"
                />
              </UTooltip>
            </template>
          </LibraryRow>
          <p v-if="entry.origin" class="mt-1 truncate text-[10px] text-dimmed">
            {{ t('library.screens.origin', { name: entry.origin.originAuthorUsername || entry.origin.authorUsername }) }}
          </p>
        </div>
      </div>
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

  <MarketplacePublishAssetModal
    v-model:open="publishOpen"
    kind="screen"
    :title="publishTarget?.title ?? ''"
    :widget-count="publishTarget?.screen.widgets.length ?? 0"
    :description="publishTarget?.meta?.description"
    :category="publishTarget?.meta?.category"
    :tags="publishTarget?.meta?.tags"
    :origin="publishTarget?.origin ?? null"
    :origin-is-mine="originIsMine"
    :publishing="publishing"
    @publish="onPublish"
  />
</template>
