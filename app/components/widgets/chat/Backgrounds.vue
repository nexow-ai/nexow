<script setup lang="ts">
// The wallpaper picker: category chips, a search box, a grid of Wikimedia Commons
// thumbnails (keyless, CORS-open), a dim slider, and None. Applying is one click; the
// chosen image's credit and licence are shown as a caption — it is someone's work.
import { onMounted, ref, watch } from 'vue'
import {
  BACKGROUND_CATEGORIES,
  DEFAULT_BACKGROUND_DIM,
  commonsSearchUrl,
  parseCommonsImages,
  type BackgroundImage
} from '~/widgets/chatBackgrounds'
import { useWidgetChatBackground } from '~/composables/widgets/useWidgetChatBackground'

const { t } = useI18n({ useScope: 'global' })
const bg = useWidgetChatBackground()

const category = ref<string>(BACKGROUND_CATEGORIES[0]!.id)
const query = ref('')
const images = ref<BackgroundImage[]>([])
const loading = ref(false)
const failed = ref(false)
let seq = 0

async function load(term: string) {
  const my = ++seq
  loading.value = true
  failed.value = false
  try {
    const json = await $fetch<unknown>(commonsSearchUrl(term, { limit: 24, width: 1920 }))
    if (my !== seq) return
    images.value = parseCommonsImages(json)
  } catch {
    if (my !== seq) return
    images.value = []
    failed.value = true
  } finally {
    if (my === seq) loading.value = false
  }
}

function pickCategory(id: string) {
  category.value = id
  query.value = ''
  void load(id)
}
let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(query, (q) => {
  if (searchTimer) clearTimeout(searchTimer)
  const term = q.trim()
  if (!term) return
  searchTimer = setTimeout(() => { void load(term) }, 350)
})
onMounted(() => { void load(category.value) })

const dim = ref(bg.choice.value.dim ?? DEFAULT_BACKGROUND_DIM)
watch(() => bg.choice.value.dim, (d) => { if (typeof d === 'number') dim.value = d })
function onDim(e: Event) {
  const v = Number((e.target as HTMLInputElement).value)
  dim.value = v
  bg.setDim(v)
}
</script>

<template>
  <div class="wc-bg">
    <div class="wc-bg-cats">
      <button
        v-for="c in BACKGROUND_CATEGORIES"
        :key="c.id"
        type="button"
        class="wc-bg-cat"
        :class="{ 'is-active': category === c.id && !query }"
        @click="pickCategory(c.id)"
      >{{ t(`widget.chat.cli.backgrounds.categories.${c.key}`) }}</button>
    </div>
    <input
      v-model="query"
      type="search"
      class="wc-bg-search"
      :placeholder="t('widget.chat.cli.backgrounds.search')"
      :aria-label="t('widget.chat.cli.backgrounds.search')"
    >
    <p v-if="failed" class="wc-bg-note wc-dim">{{ t('widget.chat.cli.backgrounds.failed') }}</p>
    <p v-else-if="!loading && !images.length" class="wc-bg-note wc-dim">{{ t('widget.chat.cli.backgrounds.empty') }}</p>
    <div class="wc-bg-grid" :class="{ 'is-loading': loading }">
      <button
        v-for="img in images"
        :key="img.id"
        type="button"
        class="wc-bg-thumb"
        :class="{ 'is-active': bg.choice.value.image?.id === img.id }"
        :title="img.title"
        :aria-label="img.title"
        @click="bg.pick(img, dim)"
      >
        <img :src="img.thumb" :alt="img.title" loading="lazy">
      </button>
    </div>
    <div class="wc-bg-foot">
      <label class="wc-bg-dim">
        <span class="wc-dim">{{ t('widget.chat.cli.backgrounds.dim') }}</span>
        <input type="range" min="0.4" max="0.9" step="0.05" :value="dim" :disabled="bg.choice.value.mode !== 'image'" @input="onDim">
      </label>
      <button type="button" class="wc-bg-none" :disabled="bg.choice.value.mode === 'none'" @click="bg.clear()">
        {{ t('widget.chat.cli.backgrounds.none') }}
      </button>
    </div>
    <p v-if="bg.choice.value.mode === 'image' && bg.choice.value.image" class="wc-bg-credit wc-dim">
      {{ bg.choice.value.image.title }}<template v-if="bg.choice.value.image.credit"> · {{ bg.choice.value.image.credit }}</template><template v-if="bg.choice.value.image.license"> · {{ bg.choice.value.image.license }}</template>
    </p>
  </div>
</template>
