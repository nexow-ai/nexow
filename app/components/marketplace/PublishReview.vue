<script setup lang="ts">
// The last screen before an irreversible public act: what ships, to whom, at what
// price, into which wallet, in plain words. Publishing is append-only, so the
// dialog says what it is about to do before it does it. Shared by the share
// dialog's review and the widget Sell modal's review, so both say it the same way.
import type { AssetKind, AssetMedia } from '~/marketplace/assetTypes'

const props = defineProps<{
  kind: AssetKind
  title: string
  summary: string
  priceUsdc?: number
  /** `warn` marks a disclosure worth a second look (a conversation, a data feed, money). */
  facts: { icon: string; text: string; warn?: boolean }[]
  media?: AssetMedia[]
  /** What the version being published looks like, and its rail number (PublishThumbnail). */
  thumbnail?: string | null
  thumbnailPending?: boolean
  versionNumber?: number | null
  canRetakeThumbnail?: boolean
}>()

const emit = defineEmits<{ retakeThumbnail: [] }>()
</script>

<template>
  <div class="flex flex-col gap-3">
    <MarketplacePublishThumbnail
      :src="props.thumbnail"
      :pending="props.thumbnailPending"
      :version="props.versionNumber"
      :title="props.title"
      :retakable="props.canRetakeThumbnail"
      @retake="emit('retakeThumbnail')"
    />

    <MarketplacePublishSubject
      :kind="props.kind"
      :title="props.title"
      :summary="props.summary"
      :price-usdc="props.priceUsdc"
    />

    <ul class="flex flex-col gap-1.5">
      <li
        v-for="(fact, i) in props.facts"
        :key="i"
        class="flex items-start gap-2 rounded-lg border p-2.5"
        :class="fact.warn ? 'border-warning/30 bg-warning/5' : 'border-default'"
      >
        <UIcon
          :name="fact.icon"
          class="mt-px size-4 shrink-0"
          :class="fact.warn ? 'text-warning' : 'text-muted'"
        />
        <span class="min-w-0 text-[11px] leading-4 text-muted">{{ fact.text }}</span>
      </li>
    </ul>

    <div v-if="props.media?.length" class="flex gap-1.5 overflow-x-auto">
      <span
        v-for="item in props.media"
        :key="item.url"
        class="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md border border-default bg-elevated/40"
      >
        <img
          v-if="item.type === 'image'"
          :src="item.url"
          alt=""
          class="size-full object-cover"
          loading="lazy"
        >
        <UIcon v-else name="i-lucide-play" class="size-4 text-muted" />
      </span>
    </div>
  </div>
</template>
