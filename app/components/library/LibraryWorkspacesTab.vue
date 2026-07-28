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

const { t } = useI18n({ useScope: 'global' })
const { workspaces, activeWorkspaceId, setActiveWorkspace, addWidget, activeDashboard } = useDashboards()
const {
  workspaceLibrary, saveWorkspace, renameWorkspaceEntry, removeWorkspaceEntry, stampWorkspaceOrigin
} = useWorkspaceLibrary()
const { installWorkspace } = useAssetInstall()
const { publish, publishing, originFromPublish } = useAssetPublish()
const { userId, profile, isAuthenticated } = useAuth()
const { openAuth } = useAuthModal()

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

function openPublish(entry: WorkspaceLibraryEntry) {
  if (!userId.value) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!isAuthenticated.value) openAuth('email')
    return
  }
  publishTarget.value = entry
  publishOpen.value = true
}

const originIsMine = computed(() => {
  const origin = publishTarget.value?.origin
  return !!origin && !!userId.value && origin.authorId === userId.value
})

const publishWidgetCount = computed(() =>
  (publishTarget.value?.screens ?? []).reduce((n, s) => n + s.widgets.length, 0)
)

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
    kind: 'workspace',
    payload: {
      kind: 'workspace',
      title: entry.title,
      ...(entry.icon ? { icon: entry.icon } : {}),
      screens: entry.screens
    },
    description: meta.description,
    category: meta.category,
    tags: meta.tags,
    connectors: detectPayloadConnectors(entry.screens),
    parentAssetId: entry.origin?.assetId ?? null,
    body: meta.body,
    shareToFeed: meta.shareToFeed
  })
  if (error || !result) {
    if (error === 'notSignedIn') openAuth('email')
    else notify({ level: 'error', title: t('marketplace.publish.failed') })
    return
  }
  await stampWorkspaceOrigin(
    entry.id,
    originFromPublish('workspace', result, profile.value?.username ?? '', entry.origin),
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
    <div class="flex flex-col gap-1">
      <LibraryRow
        v-for="workspace in liveWorkspaces"
        :key="workspace.id"
        :draggable="false"
        :title="workspace.name"
        :subtitle="t('library.workspaces.screenCount', { n: workspace.screens }, workspace.screens)"
      >
        <template #actions>
          <UButton
            v-if="workspace.id !== activeWorkspaceId"
            icon="i-lucide-crosshair"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="opacity-0 transition-opacity group-hover:opacity-100"
            :aria-label="t('library.workspaces.goTo')"
            @click="setActiveWorkspace(workspace.id)"
          />
          <UTooltip :text="t('library.workspaces.save')">
            <UButton
              icon="i-lucide-bookmark-plus"
              color="neutral"
              variant="soft"
              size="xs"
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
    <div v-else class="flex flex-col gap-2">
      <div
        v-for="entry in workspaceLibrary"
        :key="entry.id"
        class="overflow-hidden rounded-lg border border-default"
      >
        <!-- One wireframe per screen: a workspace's shape is its screens. -->
        <div class="flex gap-1 border-b border-default p-1.5">
          <MarketplaceLayoutPreview
            v-for="(screen, i) in entry.screens.slice(0, 4)"
            :key="i"
            :boxes="screenBoxes(screen)"
            dense
            class="min-w-0 flex-1"
          />
          <div
            v-if="entry.screens.length > 4"
            class="flex w-8 shrink-0 items-center justify-center rounded-md border border-dashed border-default text-[10px] font-medium text-dimmed"
          >
            +{{ entry.screens.length - 4 }}
          </div>
        </div>
        <div class="p-2">
          <LibraryRow
            :draggable="false"
            :title="entry.title"
            :subtitle="subtitleOf(entry)"
            class="!border-0 !px-0 !py-0"
            @rename="renameWorkspaceEntry(entry.id, $event)"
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
                :aria-label="t('library.workspaces.delete')"
                @click="pendingDelete = entry"
              />
              <UTooltip :text="t('library.workspaces.publish')">
                <UButton
                  icon="i-lucide-upload"
                  color="neutral"
                  variant="soft"
                  size="xs"
                  square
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
                  size="xs"
                  square
                  :loading="busy === `add:${entry.id}`"
                  :disabled="!!busy"
                  :aria-label="t('library.workspaces.add')"
                  @click="addWorkspaceCopy(entry)"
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
    :title="t('library.workspaces.deleteTitle')"
    :description="pendingDelete ? t('library.workspaces.deleteDesc', { title: pendingDelete.title }) : ''"
    :confirm-label="t('library.delete')"
    @update:open="(v) => { if (!v) pendingDelete = null }"
    @confirm="confirmDelete"
  />

  <MarketplacePublishAssetModal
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
    :publishing="publishing"
    @publish="onPublish"
  />
</template>
