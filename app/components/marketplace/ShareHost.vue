<script setup lang="ts">
// The single mounted share dialog for everything that isn't a library panel —
// a widget on the canvas, a screen tab, a workspace square. Mounted once beside
// the panels; every one of those surfaces just calls useShareHost().share*().
//
// It owns the publish round trip and the provenance stamp so the callers stay
// one-liners, and so the toast, the error copy and the lineage bookkeeping are
// identical no matter which surface started the share.
import { notify } from '~/utils/notify'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'

const { t } = useI18n({ useScope: 'global' })
const host = useShareHost()
const { request, open, postRequest, postOpen } = host
const { publish, publishing, originFromPublish } = useAssetPublish()
const { savedWallet, username } = useShareDialog()
const { openAuth } = useAuthModal()

/** Waiting on the work a share started in the background (a canvas widget's library
 *  copy and thumbnail), before the publish itself begins. Shown as the same spinner. */
const preparing = ref(false)

/**
 * The picture of the version being published: the request's stored preview, replaced by
 * its fresh capture when that lands. A reply for a request this dialog no longer shows
 * describes nothing, so it is dropped.
 */
const thumbnail = ref<string | null>(null)
const thumbnailPending = ref(false)
watch(request, (current) => {
  thumbnail.value = current?.thumbnail ?? null
  thumbnailPending.value = !!current?.thumbnailReady
  if (!current?.thumbnailReady) return
  void current.thumbnailReady
    .catch(() => null)
    .then((fresh) => {
      if (request.value !== current) return
      if (fresh) thumbnail.value = fresh
      thumbnailPending.value = false
    })
}, { immediate: true })

async function onPublish(meta: ShareMeta) {
  const current = request.value
  if (!current || preparing.value || publishing.value) return
  preparing.value = true
  let built: Awaited<ReturnType<typeof current.build>> = null
  try {
    built = await current.build(meta.scope)
  }
  catch {
    built = null
  }
  finally {
    preparing.value = false
  }
  if (!built) {
    notify({ level: 'error', title: t('marketplace.publish.failed') })
    return
  }
  const { payload, connectors } = built

  const { result, error } = await publish({
    kind: current.kind,
    payload,
    description: meta.description,
    category: meta.category,
    subcategory: meta.subcategory,
    tags: meta.tags,
    connectors,
    parentAssetId: current.origin?.assetId ?? null,
    sourcePostId: current.origin?.sourcePostId ?? null,
    body: meta.body,
    listInMarketplace: meta.listInMarketplace,
    shareToFeed: meta.shareToFeed,
    feedVisibility: meta.feedVisibility,
    priceUsdc: meta.priceUsdc,
    sellerWallet: meta.sellerWallet,
    media: meta.media,
    royaltyBps: meta.royaltyBps,
    // Only when the author ticked it AND the widget has a lineage to key it on:
    // a feed keyed on nothing could never be resolved by an installed copy.
    ...(meta.dataFeed && current.dataFeedLineageId
      ? {
          dataFeed: {
            lineageId: current.dataFeedLineageId,
            audience: meta.dataFeed.audience,
            ttlSeconds: meta.dataFeed.ttlSeconds,
            endpoints: meta.dataFeed.endpoints
          }
        }
      : {})
  })

  if (error || !result) {
    if (error === 'notSignedIn') openAuth('email')
    else {
      notify({
        level: 'error',
        title: t(`marketplace.publish.error.${error ?? 'failed'}`, t('marketplace.publish.failed'))
      })
    }
    return
  }

  await current.stamp?.(
    originFromPublish(current.kind, result, username.value, current.origin ?? undefined),
    meta
  )

  notify({
    level: 'success',
    title: t('marketplace.publish.published', { version: result.version }),
    ...(current.createdNote ? { description: current.createdNote } : {})
  })
  host.close()
}
</script>

<template>
  <!-- Lazy: both dialogs are already gated on a request, and their trees are heavy
       (the asset modal alone drags the publish flow, the wallet and its signing
       library). Without the prefix Nuxt still links them into this host's chunk — and
       this host is mounted at the workspace root, so that chunk is the boot bundle.
       Async, they arrive with the dialog that asked for them. -->
  <LazyMarketplaceShareAssetModal
    v-if="request"
    :open="open"
    :kind="request.kind"
    :title="request.title"
    :widget-count="request.widgetCount"
    :screen-count="request.screenCount"
    :summary="request.summary"
    :description="request.description"
    :category="request.category"
    :tags="request.tags"
    :origin="request.origin ?? null"
    :origin-is-mine="host.originIsMine(request.origin)"
    :saved-wallet="savedWallet"
    :publishing="publishing || preparing"
    :version-count="request.versionCount ?? 0"
    :chat-count="request.chatCount ?? 0"
    :data-feed-endpoints="request.dataFeedEndpoints ?? []"
    :is-website="request.isWebsite === true"
    :thumbnail="thumbnail"
    :thumbnail-pending="thumbnailPending"
    :version-number="request.versionNumber ?? null"
    @update:open="(v: boolean) => { if (!v) host.close() }"
    @publish="onPublish"
  />
  <LazyCommunitySharePostModal
    v-if="postRequest"
    :open="postOpen"
    :request="postRequest"
    @update:open="(v: boolean) => { if (!v) host.closePost() }"
  />
</template>
