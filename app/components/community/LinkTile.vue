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
import { linkDisplayTitle, linkProviderLabel } from '~/utils/community/boardLink'
import { tryResolveMediaEmbed } from '~/widgets/embedMedia'
import type { ProfileBoardItem } from '~/types/boards'

const props = defineProps<{ item: ProfileBoardItem }>()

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
    <div v-if="playing" class="absolute left-1 top-1 z-10 flex gap-1">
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
