<script setup lang="ts">
// One saved link, as a board tile. The whole point of saving a reel is watching
// it later without leaving, so a playable link becomes a player IN PLACE — but
// only once you ask. The iframe is mounted on demand: a board with twenty saved
// videos would otherwise spin up twenty third-party players on first paint.
//
// Playback is always the provider's own embed (see tryResolveMediaEmbed): we
// build the player URL from an id we parsed, never from provider-supplied HTML,
// and never by re-hosting the media. A link that has no embed stays a card that
// opens the original.
//
// `phone` dresses it as the phone card a moodboard tile wears (main.css → "Phone
// cards"): the preview fills the tile, fitted over a blurred copy of itself (a
// link's picture is not ours to crop), a link with no picture gets generated art,
// and the title and source ride the frosted glass.
import { linkDisplayTitle, linkProviderLabel } from '~/utils/community/boardLink'
import { textTileBackground } from '~/utils/community/postVisual'
import { tryResolveMediaEmbed } from '~/widgets/embedMedia'
import type { ProfileBoardItem } from '~/types/boards'

const props = withDefaults(defineProps<{
  item: ProfileBoardItem
  /** Wear the phone card (BoardView's 9:16 tiles). */
  phone?: boolean
}>(), { phone: false })

const { t } = useI18n({ useScope: 'global' })
const playing = ref(false)

const url = computed(() => props.item.url ?? '')
const title = computed(() => linkDisplayTitle(url.value, props.item.meta))
const providerLabel = computed(() =>
  linkProviderLabel(props.item.meta?.provider, url.value, props.item.meta?.siteName)
)

// Short links (vm.tiktok.com/…) carry no video id — only the resolved
// canonicalUrl does, which is exactly why resolve-link stores it.
const media = computed(() =>
  tryResolveMediaEmbed(url.value, {
    title: title.value,
    fallbackUrl: props.item.meta?.canonicalUrl ?? null
  })
)

// A tile that is scrolled away should not keep a video playing.
watch(() => props.item.id, () => { playing.value = false })
</script>

<template>
  <div class="relative h-full w-full">
    <WidgetsMediaEmbed v-if="playing && media" :media="media" class="h-full w-full" />

    <!-- Phone card: the preview edge to edge, what it is on the glass. -->
    <a
      v-else-if="phone"
      :href="url || undefined"
      target="_blank"
      rel="noopener noreferrer nofollow"
      class="absolute inset-0 block text-left text-white"
      data-testid="link-tile-phone"
      @click="media ? ($event.preventDefault(), playing = true) : undefined"
    >
      <template v-if="item.meta?.thumbnailUrl">
        <img
          :src="item.meta.thumbnailUrl"
          alt=""
          aria-hidden="true"
          class="phone-backdrop absolute inset-0 size-full object-cover"
          loading="lazy"
          referrerpolicy="no-referrer"
        >
        <img
          :src="item.meta.thumbnailUrl"
          :alt="title"
          class="absolute inset-0 size-full object-contain"
          loading="lazy"
          referrerpolicy="no-referrer"
        >
      </template>
      <!-- No picture: the source's mark and the title on a colour of their own. -->
      <span
        v-else
        class="absolute inset-0 flex flex-col justify-center gap-2 px-3 pb-12 pt-3"
        :style="{ background: textTileBackground(item.id) }"
        data-testid="link-tile-art"
      >
        <CommunityLinkProviderLogo
          :provider="item.meta?.provider"
          :icon-url="item.meta?.iconUrl"
          size="lg"
          tone="light"
        />
        <span class="line-clamp-6 break-words text-sm font-semibold leading-5 drop-shadow-sm">{{ title }}</span>
      </span>

      <span
        v-if="media"
        class="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
      >
        <span class="flex size-10 items-center justify-center rounded-full bg-black/70 backdrop-blur">
          <UIcon name="i-lucide-play" class="size-5 text-white" />
        </span>
      </span>

      <!-- The bottom row leaves the corner clear for the board's resize grip. -->
      <span class="phone-glass absolute inset-x-2 bottom-2 flex flex-col gap-1 rounded-xl p-2" data-testid="link-tile-glass">
        <span
          v-if="item.meta?.thumbnailUrl && title"
          class="line-clamp-2 text-[11px] font-semibold leading-4 drop-shadow-sm"
        >{{ title }}</span>
        <span class="flex min-w-0 items-center gap-1.5 pr-6">
          <CommunityLinkProviderLogo
            :provider="item.meta?.provider"
            :icon-url="item.meta?.iconUrl"
            size="xs"
            tone="light"
          />
          <span class="min-w-0 flex-1 truncate text-[10px] font-medium text-white/90">
            {{ item.meta?.authorName || providerLabel }}
          </span>
          <UIcon
            :name="media ? 'i-lucide-play' : 'i-lucide-external-link'"
            class="size-3 shrink-0 text-white/70"
          />
        </span>
      </span>
    </a>

    <a
      v-else
      :href="url || undefined"
      target="_blank"
      rel="noopener noreferrer nofollow"
      class="flex h-full w-full flex-col text-left"
      @click="media ? ($event.preventDefault(), playing = true) : undefined"
    >
      <span class="relative min-h-0 w-full flex-1 overflow-hidden">
        <img
          v-if="item.meta?.thumbnailUrl"
          :src="item.meta.thumbnailUrl"
          :alt="title"
          class="h-full w-full object-cover"
          loading="lazy"
          referrerpolicy="no-referrer"
        >
        <span
          v-else
          class="flex h-full w-full items-center justify-center overflow-hidden bg-gradient-to-br from-primary/12 via-elevated/50 to-elevated/80 p-3 text-center text-[13px] font-medium leading-5 text-highlighted"
        >{{ title }}</span>

        <span
          v-if="media"
          class="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <span class="flex size-10 items-center justify-center rounded-full bg-black/70 backdrop-blur">
            <UIcon name="i-lucide-play" class="size-5 text-white" />
          </span>
        </span>
      </span>

      <span class="flex shrink-0 items-center gap-1.5 bg-default/85 px-2 py-1.5">
        <CommunityLinkProviderLogo
          :provider="item.meta?.provider"
          :icon-url="item.meta?.iconUrl"
          size="xs"
          class="text-muted"
        />
        <span class="min-w-0 flex-1 truncate text-[10px] font-medium text-muted">
          {{ item.meta?.authorName || providerLabel }}
        </span>
        <UIcon
          :name="media ? 'i-lucide-play' : 'i-lucide-external-link'"
          class="size-3 shrink-0 text-dimmed"
        />
      </span>
    </a>

    <!-- Playing: a way back to the card, and out to the source. -->
    <div
      v-if="playing"
      class="absolute z-10 flex gap-1"
      :class="phone ? 'left-2 top-2' : 'left-1 top-1'"
    >
      <UButton
        icon="i-lucide-x"
        size="3xs"
        color="neutral"
        variant="solid"
        square
        :aria-label="t('community.saveLink.stopPlaying')"
        @click="playing = false"
      />
      <UButton
        :to="url"
        target="_blank"
        icon="i-lucide-external-link"
        size="3xs"
        color="neutral"
        variant="solid"
        square
        :aria-label="t('community.saveLink.openOriginal')"
      />
    </div>
  </div>
</template>
