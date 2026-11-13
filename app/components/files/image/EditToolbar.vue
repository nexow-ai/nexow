<script setup lang="ts">
// The image editor's tools: one row of tools and one-shot actions, and under it the
// active tool's options (crop aspect, colour and width, the resize form).
import { computed, ref, watch } from 'vue'
import type { AspectPreset, ImageTool, Size } from '~/files/imageOps'
import { ASPECT_PRESETS, lockedResize } from '~/files/imageOps'

const props = defineProps<{
  canUndo: boolean
  canRedo: boolean
  /** The image's current size (the resize form starts from it). */
  size: Size
  compact?: boolean
}>()
const tool = defineModel<ImageTool>('tool', { required: true })
const color = defineModel<string>('color', { required: true })
const width = defineModel<number>('width', { required: true })
const textSize = defineModel<number>('textSize', { required: true })
const aspect = defineModel<AspectPreset>('aspect', { required: true })
const portrait = defineModel<boolean>('portrait', { required: true })

const emit = defineEmits<{
  rotate: [dir: 1 | -1]
  flip: [axis: 'h' | 'v']
  undo: []
  redo: []
  applyCrop: []
  cancelCrop: []
  resize: [size: Size]
}>()

const { t } = useI18n({ useScope: 'global' })

const TOOLS = computed(() => [
  { id: 'pan', icon: 'i-lucide-hand', label: t('files.image.tool.pan') },
  { id: 'crop', icon: 'i-lucide-crop', label: t('files.image.tool.crop') },
  { id: 'draw', icon: 'i-lucide-pencil', label: t('files.image.tool.draw') },
  { id: 'text', icon: 'i-lucide-type', label: t('files.image.tool.text') },
  { id: 'rect', icon: 'i-lucide-square', label: t('files.image.tool.rect') },
  { id: 'ellipse', icon: 'i-lucide-circle', label: t('files.image.tool.ellipse') },
  { id: 'arrow', icon: 'i-lucide-move-up-right', label: t('files.image.tool.arrow') },
  { id: 'resize', icon: 'i-lucide-scaling', label: t('files.image.tool.resize') }
] as const)
const ACTIONS = computed(() => [
  { icon: 'i-lucide-rotate-ccw', label: t('files.image.rotateLeft'), run: () => emit('rotate', -1) },
  { icon: 'i-lucide-rotate-cw', label: t('files.image.rotateRight'), run: () => emit('rotate', 1) },
  { icon: 'i-lucide-flip-horizontal-2', label: t('files.image.flipH'), run: () => emit('flip', 'h') },
  { icon: 'i-lucide-flip-vertical-2', label: t('files.image.flipV'), run: () => emit('flip', 'v') }
])
const SWATCHES = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7', '#ffffff', '#000000']
const WIDTHS = [2, 4, 8, 16]
const TEXT_SIZES = [16, 28, 48]

const paints = computed(() => ['draw', 'rect', 'ellipse', 'arrow'].includes(tool.value))

// The resize form edits a draft and applies it as one op.
const lock = ref(true)
const draft = ref<Size>({ ...props.size })
watch([() => props.size, tool], () => { draft.value = { ...props.size } })
function setSide(side: 'w' | 'h', v: string | number) {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return
  draft.value = lockedResize(props.size, side === 'w' ? { w: n } : { h: n }, lock.value)
}
const resizeChanged = computed(() => draft.value.w !== props.size.w || draft.value.h !== props.size.h)
</script>

<template>
  <div class="flex shrink-0 flex-col gap-1 border-b border-default bg-default px-1.5 py-1">
    <div class="flex items-center gap-0.5 overflow-x-auto">
      <UTooltip v-for="it in TOOLS" :key="it.id" :text="it.label">
        <UButton
          size="sm"
          square
          :icon="it.icon"
          :color="tool === it.id ? 'primary' : 'neutral'"
          :variant="tool === it.id ? 'soft' : 'ghost'"
          :aria-label="it.label"
          :aria-pressed="tool === it.id"
          @click="tool = it.id"
        />
      </UTooltip>
      <div class="mx-1 h-5 shrink-0 border-s border-default" />
      <UTooltip v-for="a in ACTIONS" :key="a.icon" :text="a.label">
        <UButton size="sm" square color="neutral" variant="ghost" :icon="a.icon" :aria-label="a.label" @click="a.run" />
      </UTooltip>
      <div class="mx-1 h-5 shrink-0 border-s border-default" />
      <UTooltip :text="t('files.image.undo')" :kbds="['meta', 'z']">
        <UButton size="sm" square color="neutral" variant="ghost" icon="i-lucide-undo-2" :aria-label="t('files.image.undo')" :disabled="!canUndo" @click="emit('undo')" />
      </UTooltip>
      <UTooltip :text="t('files.image.redo')" :kbds="['meta', 'shift', 'z']">
        <UButton size="sm" square color="neutral" variant="ghost" icon="i-lucide-redo-2" :aria-label="t('files.image.redo')" :disabled="!canRedo" @click="emit('redo')" />
      </UTooltip>
    </div>

    <div v-if="tool !== 'pan'" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5 text-xs">
      <template v-if="tool === 'crop'">
        <div class="flex items-center gap-0.5" role="group" :aria-label="t('files.image.aspect')">
          <UButton
            v-for="a in ASPECT_PRESETS"
            :key="a"
            size="xs"
            :color="aspect === a ? 'primary' : 'neutral'"
            :variant="aspect === a ? 'soft' : 'ghost'"
            :label="a === 'free' ? t('files.image.aspectFree') : a"
            @click="aspect = a"
          />
          <UTooltip v-if="aspect !== 'free' && aspect !== '1:1'" :text="t('files.image.aspectSwap')">
            <UButton size="xs" square color="neutral" :variant="portrait ? 'soft' : 'ghost'" icon="i-lucide-rotate-ccw-square" :aria-label="t('files.image.aspectSwap')" @click="portrait = !portrait" />
          </UTooltip>
        </div>
        <div class="ms-auto flex items-center gap-1">
          <UButton size="xs" color="neutral" variant="ghost" :label="t('files.image.cancel')" @click="emit('cancelCrop')" />
          <UButton size="xs" color="primary" icon="i-lucide-check" :label="t('files.image.applyCrop')" @click="emit('applyCrop')" />
        </div>
      </template>

      <template v-else-if="tool === 'resize'">
        <label class="flex items-center gap-1 text-muted">
          {{ t('files.image.width') }}
          <UInput :model-value="draft.w" type="number" size="xs" :min="1" class="w-20" @update:model-value="setSide('w', $event)" />
        </label>
        <UTooltip :text="t('files.image.lockAspect')">
          <UButton size="xs" square color="neutral" :variant="lock ? 'soft' : 'ghost'" :icon="lock ? 'i-lucide-lock' : 'i-lucide-lock-open'" :aria-label="t('files.image.lockAspect')" :aria-pressed="lock" @click="lock = !lock" />
        </UTooltip>
        <label class="flex items-center gap-1 text-muted">
          {{ t('files.image.height') }}
          <UInput :model-value="draft.h" type="number" size="xs" :min="1" class="w-20" @update:model-value="setSide('h', $event)" />
        </label>
        <UButton class="ms-auto" size="xs" color="primary" icon="i-lucide-check" :label="t('files.image.applyResize')" :disabled="!resizeChanged" @click="emit('resize', draft)" />
      </template>

      <template v-else>
        <UPopover>
          <UTooltip :text="t('files.image.color')">
            <button
              type="button"
              class="size-7 shrink-0 rounded-full border-2 border-default shadow-sm"
              :style="{ backgroundColor: color }"
              :aria-label="t('files.image.color')"
            />
          </UTooltip>
          <template #content>
            <div class="grid grid-cols-4 gap-1.5 p-2">
              <button
                v-for="c in SWATCHES"
                :key="c"
                type="button"
                class="size-8 rounded-full border border-default"
                :class="c === color ? 'outline-2 outline-offset-2 outline-primary' : ''"
                :style="{ backgroundColor: c }"
                :aria-label="c"
                @click="color = c"
              />
              <label class="col-span-4 flex items-center gap-2 pt-1 text-xs text-muted">
                <input :value="color" type="color" class="size-7 cursor-pointer rounded border border-default bg-transparent" @input="color = ($event.target as HTMLInputElement).value">
                {{ t('files.image.customColor') }}
              </label>
            </div>
          </template>
        </UPopover>
        <div v-if="paints" class="flex items-center gap-0.5" role="group" :aria-label="t('files.image.strokeWidth')">
          <UButton
            v-for="w in WIDTHS"
            :key="w"
            size="xs"
            square
            color="neutral"
            :variant="width === w ? 'soft' : 'ghost'"
            :aria-label="t('files.image.strokeWidthN', { n: w })"
            :aria-pressed="width === w"
            @click="width = w"
          >
            <span class="flex size-4 items-center justify-center">
              <span class="rounded-full bg-current" :style="{ width: `${Math.min(w, 14) + 2}px`, height: `${Math.min(w, 14) + 2}px` }" />
            </span>
          </UButton>
        </div>
        <div v-else class="flex items-center gap-0.5" role="group" :aria-label="t('files.image.textSize')">
          <UButton
            v-for="(s, i) in TEXT_SIZES"
            :key="s"
            size="xs"
            square
            color="neutral"
            :variant="textSize === s ? 'soft' : 'ghost'"
            :aria-label="t('files.image.textSizeN', { n: s })"
            :aria-pressed="textSize === s"
            @click="textSize = s"
          >
            <span class="flex size-4 items-center justify-center font-semibold" :style="{ fontSize: `${10 + i * 3}px` }">A</span>
          </UButton>
        </div>
        <span v-if="tool === 'text' && !compact" class="text-dimmed">{{ t('files.image.textHint') }}</span>
      </template>
    </div>
  </div>
</template>
