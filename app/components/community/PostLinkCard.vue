<script setup lang="ts">
// A shared link, as it appears inside a post. Two things make it more than a
// bookmark:
//
//   - it wears its source's LOGO (brand mark for a platform we know, the site's
//     own favicon otherwise), so a feed reads at a glance;
//   - if the link is playable, it plays HERE. Press play and the card becomes
//     the provider's own player; nobody has to leave to watch a Reel.
//
// The player is mounted on demand — a feed of twenty video links must not spin
// up twenty third-party iframes on first paint — and it is always the provider's
// own embed URL, built from an id we parsed ourselves (see tryResolveMediaEmbed).
// We never render provider-supplied HTML and never re-host the media.
import { linkArtifactDomain, type PostLinkArtifact } from '~/utils/community/postLink'
import { linkProvider, linkProviderLabel } from '~/utils/community/linkProviders'
import { playerFrameClass } from '~/utils/community/linkPlayer'
import { tryResolveMediaEmbed } from '~/widgets/embedMedia'

const props = defineProps<{
  artifact: PostLinkArtifact
  /** The permalink stage: the link IS the page, so its poster gets the room a
   *  feed card can't spare. */
  stage?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const playing = ref(false)

const title = computed(() => props.artifact.title || props.artifact.url)
const domain = computed(() => linkArtifactDomain(props.artifact))
const providerLabel = computed(() =>
  linkProviderLabel(props.artifact.provider, props.artifact.url, props.artifact.siteName)
)
// "TikTok · tiktok.com" says the same thing twice. The host is only worth the
// room when the label came from somewhere other than a brand we recognise.
const showDomain = computed(() => !linkProvider(props.artifact.provider) && domain.value !== providerLabel.value)

// Short links (vm.tiktok.com/…) carry no video id — only the canonicalUrl the
// unfurler resolved does, which is exactly why it is stored.
const media = computed(() =>
  tryResolveMediaEmbed(props.artifact.url, {
    title: title.value,
    fallbackUrl: props.artifact.canonicalUrl ?? null
  })
)
const frameClass = computed(() => (media.value ? playerFrameClass(media.value) : ''))

// A card scrolled out of the feed (or recycled onto another post) must not keep
// a video running behind it.
watch(() => props.artifact.url, () => { playing.value = false })
</script>

<template>
  <div class="overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/30">
    <!-- Playing: the provider's own player, in place of the poster. -->
    <div v-if="playing && media" class="relative w-full bg-black" :class="frameClass">
      <WidgetsMediaEmbed :media="media" />
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="solid"
        size="3xs"
        square
        class="absolute right-1.5 top-1.5 z-10"
        :aria-label="t('community.link.close')"
        @click.stop="playing = false"
      />
    </div>

    <!-- Playable, not yet playing: the poster IS the play button. -->
    <button
      v-else-if="media && artifact.thumbnailUrl"
      type="button"
      class="group/play relative block w-full cursor-pointer"
      :aria-label="t('community.link.playOn', { provider: providerLabel })"
      @click.stop="playing = true"
    >
      <img
        :src="artifact.thumbnailUrl"
        :alt="artifact.title ?? ''"
        class="w-full border-b border-[color-mix(in_oklch,gray_40%,transparent)] object-cover"
        :class="stage ? 'max-h-[min(62dvh,40rem)]' : 'max-h-72'"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
      <span class="absolute inset-0 flex items-center justify-center bg-black/20 transition-colors group-hover/play:bg-black/35">
        <span class="flex size-12 items-center justify-center rounded-full bg-black/65 backdrop-blur transition-transform group-hover/play:scale-110">
          <UIcon name="i-lucide-play" class="size-6 text-white" />
        </span>
      </span>
      <span class="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur">
        <CommunityLinkProviderLogo :provider="artifact.provider" :icon-url="artifact.iconUrl" size="xs" tone="light" />
        {{ providerLabel }}
      </span>
    </button>

    <!-- Playable but the source gave us no poster (Instagram often refuses):
         still offer playback, just without a picture to press. -->
    <button
      v-else-if="media"
      type="button"
      class="flex w-full items-center gap-2 border-b border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40 px-3 py-2 text-left text-xs font-medium text-highlighted hover:bg-elevated/70"
      @click.stop="playing = true"
    >
      <UIcon name="i-lucide-play" class="size-4 shrink-0 text-primary" />
      {{ t('community.link.playOn', { provider: providerLabel }) }}
    </button>

    <!-- Not playable: the poster opens the original, as it always did. -->
    <a
      v-else-if="artifact.thumbnailUrl"
      :href="artifact.url"
      target="_blank"
      rel="noopener noreferrer nofollow"
      class="block"
      :aria-label="t('community.link.open')"
      @click.stop
    >
      <img
        :src="artifact.thumbnailUrl"
        :alt="artifact.title ?? ''"
        class="w-full border-b border-[color-mix(in_oklch,gray_40%,transparent)] object-cover"
        :class="stage ? 'max-h-[min(62dvh,40rem)]' : 'max-h-72'"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
    </a>

    <a
      :href="artifact.url"
      target="_blank"
      rel="noopener noreferrer nofollow"
      class="group/link flex items-start gap-2 px-3 py-2"
      @click.stop
    >
      <span class="min-w-0 flex-1">
        <span
          class="block truncate font-medium text-highlighted group-hover/link:underline"
          :class="stage ? 'text-base' : 'text-sm'"
        >
          {{ title }}
        </span>
        <span v-if="artifact.description" class="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted">
          {{ artifact.description }}
        </span>
        <span class="mt-1 flex items-center gap-1.5 text-[11px] text-dimmed">
          <CommunityLinkProviderLogo :provider="artifact.provider" :icon-url="artifact.iconUrl" size="xs" />
          <span class="truncate">{{ artifact.authorName || providerLabel }}</span>
          <span v-if="showDomain && domain" class="truncate text-dimmed/70">· {{ domain }}</span>
        </span>
      </span>
      <UIcon name="i-lucide-external-link" class="mt-0.5 size-3.5 shrink-0 text-dimmed" />
    </a>
  </div>
</template>
