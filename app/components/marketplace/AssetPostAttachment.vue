<script setup lang="ts">
// A screen or workspace attached to a community post.
//
// The post carries only the PREVIEW (layout wireframe + counts + the asset id) —
// code never rides the feed. "Add" pulls the runnable payload through the install
// RPC, which is also what counts the download and stamps the copy's provenance, so
// installing from the feed and installing from the Marketplace panel are the same
// operation with the same lineage consequences.
import { notify } from '~/utils/notify'
import { parseAssetPreview, type ScreenAssetPreview, type WorkspaceAssetPreview } from '~/marketplace/assetTypes'

const props = defineProps<{
  /** The post's `kind` — 'screen' or 'workspace'. */
  kind: 'screen' | 'workspace'
  /** The post's artifact jsonb (a preview, with the asset id it came from). */
  artifact: unknown
  installCount?: number
}>()

const { t } = useI18n({ useScope: 'global' })
const { installFromMarketplace } = useAssetInstall()

const preview = computed(() => parseAssetPreview(props.kind, props.artifact))
const screen = computed(() => (props.kind === 'screen' ? (preview.value as ScreenAssetPreview | null) : null))
const workspace = computed(() =>
  props.kind === 'workspace' ? (preview.value as WorkspaceAssetPreview | null) : null
)
const assetId = computed(() => screen.value?.assetId ?? workspace.value?.assetId ?? null)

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
    const kind = await installFromMarketplace(assetId.value, target)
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

const historyOpen = ref(false)
</script>

<template>
  <div v-if="preview" class="mt-3 overflow-hidden rounded-lg border border-default">
    <div class="flex items-center gap-2 border-b border-default bg-elevated/40 px-2.5 py-2">
      <UIcon
        :name="props.kind === 'workspace' ? 'i-lucide-layers' : 'i-lucide-layout-dashboard'"
        class="size-4 shrink-0 text-primary"
      />
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-highlighted">
          {{ preview.title || t(`marketplace.kinds.${props.kind}`) }}
        </p>
        <p class="text-[11px] text-dimmed">
          {{ t(`marketplace.kinds.${props.kind}`) }} · {{ contents }}<template v-if="installs"> · {{ t('community.artifact.installs', { n: installs }) }}</template>
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <UButton
          v-if="assetId"
          icon="i-lucide-git-branch"
          color="neutral"
          variant="ghost"
          size="3xs"
          :aria-label="t('marketplace.history.open')"
          :title="t('marketplace.history.open')"
          @click="historyOpen = true"
        />
        <UButton
          icon="i-lucide-layout-dashboard"
          color="neutral"
          variant="ghost"
          size="3xs"
          :loading="busy === 'canvas'"
          :disabled="!assetId || !!busy"
          :aria-label="props.kind === 'workspace' ? t('marketplace.addWorkspace') : t('marketplace.addScreen')"
          :title="props.kind === 'workspace' ? t('marketplace.addWorkspace') : t('marketplace.addScreen')"
          @click="install('canvas')"
        />
        <UButton
          :icon="added ? 'i-lucide-check' : 'i-lucide-plus'"
          :label="added ? t('community.artifact.addedShort') : t('community.artifact.add')"
          :color="added ? 'neutral' : 'primary'"
          :variant="added ? 'subtle' : 'soft'"
          size="3xs"
          :loading="busy === 'library'"
          :disabled="!assetId || added || !!busy"
          @click="install('library')"
        />
      </div>
    </div>

    <div v-if="screen" class="p-2">
      <MarketplaceLayoutPreview :boxes="screen.boxes" />
    </div>
    <div v-else-if="workspace" class="flex gap-1.5 p-2">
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
  </div>
</template>
