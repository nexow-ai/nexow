<script setup lang="ts">
// Screenshots and a demo clip for the listing page, by link.
//
// URLs rather than uploads: the payload boundary publishing feeds is "code only,
// never prompts", and it stays narrow by never carrying binaries. The kind is
// guessed from the URL, so pasting a link is the whole interaction.
import { MAX_ASSET_MEDIA, isMediaUrl, mediaTypeOf, type AssetMedia } from '~/marketplace/assetTypes'

const media = defineModel<AssetMedia[]>({ required: true })

const { t } = useI18n({ useScope: 'global' })

/** The link being typed. Local: the host remounts this per dialog session. */
const mediaUrl = ref('')

const mediaUrlValid = computed(() => !mediaUrl.value.trim() || isMediaUrl(mediaUrl.value.trim()))
const canAddMedia = computed(
  () => media.value.length < MAX_ASSET_MEDIA
    && !!mediaUrl.value.trim()
    && mediaUrlValid.value
    && !media.value.some((m) => m.url === mediaUrl.value.trim())
)

function addMedia() {
  if (!canAddMedia.value) return
  const url = mediaUrl.value.trim()
  media.value = [...media.value, { type: mediaTypeOf(url), url }]
  mediaUrl.value = ''
}

function removeMedia(url: string) {
  media.value = media.value.filter((m) => m.url !== url)
}
</script>

<template>
  <section class="flex flex-col gap-2">
    <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
      {{ t('marketplace.publish.mediaTitle') }}
    </h3>
    <p class="text-[11px] leading-4 text-muted">{{ t('marketplace.publish.mediaHint') }}</p>

    <div v-if="media.length" class="flex flex-wrap gap-1.5">
      <div
        v-for="item in media"
        :key="item.url"
        class="group/media relative h-16 w-24 overflow-hidden rounded-md border border-default bg-elevated/40"
      >
        <img
          v-if="item.type === 'image'"
          :src="item.url"
          alt=""
          class="size-full object-cover"
          loading="lazy"
        >
        <span v-else class="flex size-full items-center justify-center">
          <UIcon name="i-lucide-clapperboard" class="size-5 text-muted" />
        </span>
        <button
          type="button"
          class="absolute right-0.5 top-0.5 flex size-5 items-center justify-center rounded-full bg-default/90 opacity-0 shadow-sm backdrop-blur transition-opacity group-hover/media:opacity-100 focus-visible:opacity-100"
          :aria-label="t('marketplace.publish.mediaRemove')"
          @click="removeMedia(item.url)"
        >
          <UIcon name="i-lucide-x" class="size-3 text-muted" />
        </button>
      </div>
    </div>

    <div v-if="media.length < MAX_ASSET_MEDIA" class="flex items-center gap-1.5">
      <UInput
        v-model="mediaUrl"
        size="sm"
        class="min-w-0 flex-1"
        type="url"
        inputmode="url"
        :placeholder="t('marketplace.publish.mediaPlaceholder')"
        :color="mediaUrl && !mediaUrlValid ? 'error' : undefined"
        :aria-label="t('marketplace.publish.mediaLabel')"
        @keydown.enter.prevent="addMedia"
      />
      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="soft"
        size="xs"
        square
        :disabled="!canAddMedia"
        :aria-label="t('marketplace.publish.mediaAdd')"
        @click="addMedia"
      />
    </div>
    <p v-if="mediaUrl && !mediaUrlValid" class="text-[11px] leading-4 text-error">
      {{ t('marketplace.publish.mediaInvalid') }}
    </p>
  </section>
</template>
