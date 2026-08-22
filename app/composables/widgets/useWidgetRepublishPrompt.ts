// After the author saves a new local version of something they already published,
// offer to republish the marketplace listing and/or reshare the community post.
// Session-dismissed per widget+version so the same version does not nag again.

import { getWidgetRecord } from '~/widgets/db'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import { useShareDialog } from '~/composables/marketplace/useShareDialog'
import { useShareHost } from '~/composables/marketplace/useShareHost'

export function useWidgetRepublishPrompt(opts: {
  widgetId: MaybeRefOrGetter<string>
  title: MaybeRefOrGetter<string>
}) {
  const { originIsMine } = useShareDialog()
  const shareHost = useShareHost()

  const open = ref(false)
  const origin = ref<AssetOrigin | null>(null)
  const offeredVersionId = ref<string | null>(null)
  const dismissed = useState<Record<string, string>>('nexow-republish-dismissed', () => ({}))

  const hasMarketplace = computed(() => !!origin.value?.assetId)
  const hasCommunity = computed(() => !!origin.value?.postId)

  watch(() => toValue(opts.widgetId), () => {
    open.value = false
    origin.value = null
    offeredVersionId.value = null
  })

  async function offer() {
    const id = toValue(opts.widgetId)
    const rec = await getWidgetRecord(id)
    if (!rec?.origin || !originIsMine(rec.origin)) return
    if (!rec.origin.assetId && !rec.origin.postId) return
    if ((rec.versions?.length ?? 0) < 2) return
    const versionId = rec.activeVersionId
    if (!versionId || dismissed.value[id] === versionId) return
    origin.value = rec.origin
    offeredVersionId.value = versionId
    open.value = true
  }

  function dismiss() {
    const id = toValue(opts.widgetId)
    if (offeredVersionId.value) {
      dismissed.value = { ...dismissed.value, [id]: offeredVersionId.value }
    }
    open.value = false
  }

  function republishMarketplace() {
    const widget = { id: toValue(opts.widgetId), title: toValue(opts.title) }
    dismiss()
    void shareHost.shareCanvasWidget(widget)
  }

  function reshareCommunity() {
    const widget = { id: toValue(opts.widgetId), title: toValue(opts.title) }
    dismiss()
    void shareHost.shareCanvasCommunity(widget)
  }

  return {
    open,
    origin,
    hasMarketplace,
    hasCommunity,
    offer,
    dismiss,
    republishMarketplace,
    reshareCommunity
  }
}
