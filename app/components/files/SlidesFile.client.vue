<script setup lang="ts">
// A PowerPoint deck (.pptx), read-only: each slide as a card with its title, its text and
// its pictures (~/files/pptxSlides). Not a faithful render — layouts and themes are not
// drawn — but the deck reads on the canvas and its text reaches wired widgets.
import { onBeforeUnmount, ref } from 'vue'
import type { FileFormatProps } from '~/files/editor'
import { readPptx } from '~/files/pptxSlides'

const props = defineProps<FileFormatProps>()
const emit = defineEmits<{ dirty: [dirty: boolean]; error: [message: string] }>()
const { t } = useI18n({ useScope: 'global' })

interface SlideView { title: string; paragraphs: string[]; images: string[] }
const slides = ref<SlideView[] | null>(null)
const urls: string[] = []

props.loadBytes()
  .then(readPptx)
  .then((read) => {
    slides.value = read.map((s) => ({
      title: s.title,
      paragraphs: s.paragraphs,
      images: s.images.map((img) => {
        const url = URL.createObjectURL(new Blob([img.bytes as BlobPart], { type: img.mime }))
        urls.push(url)
        return url
      })
    }))
  })
  .catch(() => emit('error', t('files.slides.loadFailed')))

onBeforeUnmount(() => urls.forEach((u) => URL.revokeObjectURL(u)))

defineExpose({ exportFile: async () => null })
</script>

<template>
  <div class="h-full overflow-auto bg-elevated/40 p-3">
    <p v-if="slides && !slides.length" class="p-4 text-center text-sm text-muted">{{ t('files.slides.empty') }}</p>
    <ol v-else-if="slides" class="mx-auto flex max-w-3xl flex-col gap-3">
      <li
        v-for="(slide, i) in slides"
        :key="i"
        class="flex aspect-video flex-col gap-2 overflow-hidden rounded-lg border border-default bg-default p-4 shadow-sm"
        :aria-label="t('files.slides.slide', { n: i + 1 })"
      >
        <div class="flex items-baseline gap-2">
          <span class="text-xs tabular-nums text-dimmed">{{ i + 1 }}</span>
          <h3 v-if="slide.title" class="min-w-0 truncate text-base font-semibold">{{ slide.title }}</h3>
        </div>
        <div class="flex min-h-0 flex-1 gap-3">
          <ul v-if="slide.paragraphs.length" class="min-w-0 flex-1 list-disc space-y-1 overflow-hidden ps-5 text-sm">
            <li v-for="(line, j) in slide.paragraphs" :key="j">{{ line }}</li>
          </ul>
          <img
            v-if="slide.images[0]"
            :src="slide.images[0]"
            alt=""
            class="min-h-0 min-w-0 object-contain"
            :class="slide.paragraphs.length ? 'max-w-[45%]' : 'mx-auto max-w-full'"
          >
        </div>
      </li>
    </ol>
  </div>
</template>
