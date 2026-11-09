<script setup lang="ts">
// Choosing the picture: an emoji or a symbol on a colour, a photo with a crop, or a crop of the
// widget's own snapshot. It holds no pixels of its own: it describes a choice, and
// ~/widgets/pwa/iconRender draws it, so what the preview shows is what gets uploaded.
import { WIDGET_ICON_GLYPH_NAMES } from '~/widgets/pwa/glyphs'
import { WIDGET_ICON_BACKGROUNDS, type IconCrop, type WidgetIconChoice } from '~/widgets/pwa/iconRender'

const props = defineProps<{
  /** The widget's captured still, offered as a starting point when there is one. */
  snapshot?: string | null
}>()
const choice = defineModel<WidgetIconChoice>({ required: true })

const { t } = useI18n({ useScope: 'global' })

/** Reach-for-first emoji: the same list as the mobile editor. The full picker is one tap away. */
const QUICK_EMOJI = ['📈', '📉', '💹', '💰', '💶', '💵', '🪙', '🏦', '📊', '📰', '🔔', '⏰', '🌍', '☀️', '⚡', '🔥', '🚀', '🎯', '⭐', '❤️']

type Tab = 'emoji' | 'glyph' | 'image'
const tab = ref<Tab>(choice.value.kind)
const tabs = computed(() => [
  { value: 'emoji', label: t('widget.install.tabEmoji'), icon: 'i-lucide-smile' },
  { value: 'glyph', label: t('widget.install.tabSymbol'), icon: 'i-lucide-shapes' },
  { value: 'image', label: t('widget.install.tabPhoto'), icon: 'i-lucide-image' }
])

const background = computed(() => (choice.value.kind === 'image' ? WIDGET_ICON_BACKGROUNDS[0]! : choice.value.background))

function pickEmoji(emoji: string): void {
  choice.value = { kind: 'emoji', emoji, background: background.value }
}
function pickGlyph(glyph: string): void {
  choice.value = { kind: 'glyph', glyph, background: background.value }
}
function pickBackground(next: string): void {
  if (choice.value.kind === 'emoji') choice.value = { ...choice.value, background: next }
  else if (choice.value.kind === 'glyph') choice.value = { ...choice.value, background: next }
}

// Moving to a tab shows that tab's kind straight away instead of leaving the old icon up.
watch(tab, (next) => {
  if (next === choice.value.kind) return
  if (next === 'emoji') pickEmoji(QUICK_EMOJI[0]!)
  else if (next === 'glyph') pickGlyph(WIDGET_ICON_GLYPH_NAMES[0]!)
  else if (imageUrl.value) useImage(imageUrl.value)
  else if (props.snapshot) useImage(props.snapshot)
})

// ---- photo + crop ----------------------------------------------------------
const imageUrl = ref<string | null>(choice.value.kind === 'image' ? choice.value.url : null)
const natural = ref({ width: 1, height: 1 })
const zoom = ref(1)
const centre = ref({ x: 0.5, y: 0.5 })
const fileError = ref(false)
let objectUrl: string | null = null

function clampCentre(next: { x: number; y: number }): { x: number; y: number } {
  const { width, height } = cropFractions()
  return {
    x: Math.min(1 - width / 2, Math.max(width / 2, next.x)),
    y: Math.min(1 - height / 2, Math.max(height / 2, next.y))
  }
}

function cropFractions(): { width: number; height: number } {
  const edge = Math.min(natural.value.width, natural.value.height) / zoom.value
  return { width: edge / natural.value.width, height: edge / natural.value.height }
}

function currentCrop(): IconCrop {
  const { width, height } = cropFractions()
  return { x: centre.value.x - width / 2, y: centre.value.y - height / 2, width, height }
}

function applyCrop(): void {
  if (imageUrl.value) choice.value = { kind: 'image', url: imageUrl.value, crop: currentCrop() }
}

function useImage(url: string): void {
  imageUrl.value = url
  zoom.value = 1
  centre.value = { x: 0.5, y: 0.5 }
  const probe = new Image()
  if (/^https?:/.test(url)) probe.crossOrigin = 'anonymous'
  probe.onload = () => {
    natural.value = { width: probe.naturalWidth || 1, height: probe.naturalHeight || 1 }
    applyCrop()
  }
  probe.src = url
}

function onFile(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0]
  ;(event.target as HTMLInputElement).value = ''
  fileError.value = false
  if (!file) return
  if (!file.type.startsWith('image/') || file.size > 12 * 1024 * 1024) {
    fileError.value = true
    return
  }
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = URL.createObjectURL(file)
  useImage(objectUrl)
}

watch(zoom, () => {
  centre.value = clampCentre(centre.value)
  applyCrop()
})

const cropBox = useTemplateRef<HTMLElement>('cropBox')
let drag: { x: number; y: number; from: { x: number; y: number } } | null = null
function onCropDown(event: PointerEvent): void {
  drag = { x: event.clientX, y: event.clientY, from: { ...centre.value } }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
function onCropMove(event: PointerEvent): void {
  if (!drag || !cropBox.value) return
  const box = cropBox.value.getBoundingClientRect()
  const { width, height } = cropFractions()
  // The window shows `width` of the image, so a drag across it moves that fraction.
  centre.value = clampCentre({
    x: drag.from.x - ((event.clientX - drag.x) / box.width) * width,
    y: drag.from.y - ((event.clientY - drag.y) / box.height) * height
  })
}
function onCropUp(): void {
  if (drag) applyCrop()
  drag = null
}

const cropStyle = computed(() => {
  const { width, height } = cropFractions()
  return {
    backgroundImage: imageUrl.value ? `url("${imageUrl.value}")` : undefined,
    backgroundSize: `${100 / width}% ${100 / height}%`,
    backgroundPosition: `${width >= 1 ? 50 : ((centre.value.x - width / 2) / (1 - width)) * 100}% ${height >= 1 ? 50 : ((centre.value.y - height / 2) / (1 - height)) * 100}%`
  }
})

onBeforeUnmount(() => {
  if (objectUrl) URL.revokeObjectURL(objectUrl)
})
</script>

<template>
  <div class="flex flex-col gap-3">
    <UTabs v-model="tab" :items="tabs" :content="false" size="xs" class="w-full" />

    <template v-if="tab === 'emoji'">
      <div class="grid grid-cols-10 gap-1">
        <button
          v-for="emoji in QUICK_EMOJI"
          :key="emoji"
          type="button"
          class="flex aspect-square items-center justify-center rounded-md text-lg transition-colors hover:bg-elevated"
          :class="choice.kind === 'emoji' && choice.emoji === emoji ? 'bg-elevated ring-1 ring-primary' : ''"
          :aria-label="emoji"
          @click="pickEmoji(emoji)"
        >
          {{ emoji }}
        </button>
      </div>
      <AccountMessagesEmojiPicker :stickers="false" logos="off" side="top" align="start" @select="(value: string) => pickEmoji(value)">
        <UButton :label="t('widget.install.moreEmoji')" icon="i-lucide-smile-plus" color="neutral" variant="ghost" size="xs" />
      </AccountMessagesEmojiPicker>
    </template>

    <div v-else-if="tab === 'glyph'" class="grid max-h-36 grid-cols-8 gap-1 overflow-y-auto">
      <button
        v-for="glyph in WIDGET_ICON_GLYPH_NAMES"
        :key="glyph"
        type="button"
        class="flex aspect-square items-center justify-center rounded-md transition-colors hover:bg-elevated"
        :class="choice.kind === 'glyph' && choice.glyph === glyph ? 'bg-elevated ring-1 ring-primary' : ''"
        :aria-label="glyph"
        @click="pickGlyph(glyph)"
      >
        <UIcon :name="`i-lucide-${glyph}`" class="size-4" />
      </button>
    </div>

    <div v-else class="flex flex-col gap-2">
      <div class="flex flex-wrap gap-2">
        <UButton as="label" :label="t('widget.install.upload')" icon="i-lucide-upload" color="neutral" variant="soft" size="xs" class="cursor-pointer">
          <input type="file" accept="image/*" class="sr-only" @change="onFile">
        </UButton>
        <UButton
          v-if="snapshot"
          :label="t('widget.install.useSnapshot')"
          icon="i-lucide-camera"
          color="neutral"
          variant="soft"
          size="xs"
          @click="useImage(snapshot!)"
        />
      </div>
      <p v-if="fileError" role="alert" class="text-xs text-error">{{ t('widget.install.fileError') }}</p>
      <div v-if="imageUrl" class="flex items-center gap-3">
        <div
          ref="cropBox"
          class="size-24 shrink-0 cursor-grab touch-none rounded-xl bg-no-repeat ring-1 ring-default active:cursor-grabbing"
          :style="cropStyle"
          role="img"
          :aria-label="t('widget.install.cropHint')"
          @pointerdown="onCropDown"
          @pointermove="onCropMove"
          @pointerup="onCropUp"
          @pointercancel="onCropUp"
        />
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <p class="text-xs text-muted">{{ t('widget.install.cropHint') }}</p>
          <USlider v-model="zoom" :min="1" :max="4" :step="0.05" size="xs" :aria-label="t('widget.install.zoom')" />
        </div>
      </div>
      <p v-else class="text-xs text-muted">{{ t('widget.install.photoHint') }}</p>
    </div>

    <div v-if="tab !== 'image'" class="flex flex-wrap items-center gap-1.5" role="radiogroup" :aria-label="t('widget.install.background')">
      <button
        v-for="swatch in WIDGET_ICON_BACKGROUNDS"
        :key="swatch"
        type="button"
        role="radio"
        :aria-checked="background === swatch"
        :aria-label="swatch"
        class="size-5 rounded-full ring-offset-2 ring-offset-(--ui-bg) transition-transform hover:scale-110"
        :class="background === swatch ? 'ring-2 ring-primary' : 'ring-1 ring-default'"
        :style="{ background: swatch }"
        @click="pickBackground(swatch)"
      />
    </div>
  </div>
</template>
