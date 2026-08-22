<script setup lang="ts">
// Always-visible header links to the marketplace listing and/or community post
// this widget was published from (or installed from). Reads WidgetRecord.origin
// the same way PublicBadge reads the live record.
import { getWidgetRecord } from '~/widgets/db'
import { publicPostPath } from '~/utils/community/postUrl'
import { useWidgetOriginTick } from '~/composables/widgets/useWidgetOriginTick'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'

const props = defineProps<{ widgets: { id: string; title: string }[] }>()

const { t } = useI18n({ useScope: 'global' })
const marketplace = useMarketplacePanel()
const originTick = useWidgetOriginTick()

const assetId = ref<string | null>(null)
const postId = ref<string | null>(null)
let seq = 0

async function load() {
  const gen = ++seq
  let nextAsset: string | null = null
  let nextPost: string | null = null
  for (const w of props.widgets) {
    const rec = await getWidgetRecord(w.id)
    if (gen !== seq) return
    if (!nextAsset && rec?.origin?.assetId) nextAsset = rec.origin.assetId
    const community = rec?.origin?.postId || rec?.origin?.sourcePostId
    if (!nextPost && community) nextPost = community
    if (nextAsset && nextPost) break
  }
  if (gen !== seq) return
  assetId.value = nextAsset
  postId.value = nextPost
}

watch(
  () => `${props.widgets.map((w) => w.id).join('|')}:${originTick.value}`,
  load,
  { immediate: true }
)

function openMarket() {
  if (assetId.value) marketplace.openMarketItem(assetId.value)
}

function openPost() {
  if (postId.value) void navigateTo(publicPostPath(postId.value))
}
</script>

<template>
  <div v-if="assetId || postId" class="flex shrink-0 items-center gap-0.5">
    <UTooltip v-if="assetId" :text="t('widget.publishLinks.marketplace')">
      <button
        type="button"
        class="flex size-4 shrink-0 items-center justify-center rounded-sm bg-elevated text-primary"
        :aria-label="t('widget.publishLinks.marketplace')"
        @pointerdown.stop
        @click.stop="openMarket"
      >
        <UIcon name="i-lucide-store" class="size-2.5" />
      </button>
    </UTooltip>
    <UTooltip v-if="postId" :text="t('widget.publishLinks.community')">
      <button
        type="button"
        class="flex size-4 shrink-0 items-center justify-center rounded-sm bg-elevated text-primary"
        :aria-label="t('widget.publishLinks.community')"
        @pointerdown.stop
        @click.stop="openPost"
      >
        <UIcon name="i-lucide-users" class="size-2.5" />
      </button>
    </UTooltip>
  </div>
</template>
