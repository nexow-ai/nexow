<script setup lang="ts">
// A labelled Kwami slider — kwami-app's BaseSlider: the name on the left, the value
// in a pill on the right (click it to type an exact number; Enter keeps it, Escape
// drops it), and a full-width track under both, so a narrow side panel still gets
// a long, precise drag instead of a stub squeezed between label and number.
import type { Limit } from '~/kwami/blobConfig'

const props = defineProps<{
  label: string
  modelValue: number
  limit: Limit
  unit?: string
  /** Screen-reader name when the visible label is only an axis letter. */
  ariaLabel?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [number] }>()

/** Decimals follow the step, so 0.001-step spin doesn't read as "0". */
const decimals = computed(() => {
  const { step } = props.limit
  return step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0
})
const display = computed(() => props.modelValue.toFixed(decimals.value))

const editing = ref(false)
const draft = ref('')
const inputEl = ref<HTMLInputElement | null>(null)

async function startEdit() {
  draft.value = display.value
  editing.value = true
  await nextTick()
  inputEl.value?.select()
}

function commit() {
  if (!editing.value) return
  editing.value = false
  const n = Number.parseFloat(draft.value)
  if (!Number.isFinite(n)) return
  const { min, max } = props.limit
  emit('update:modelValue', Math.min(max, Math.max(min, n)))
}

function onSlider(v: number | number[] | undefined) {
  if (typeof v === 'number') emit('update:modelValue', v)
}

// USlider hard-codes aria-label="Thumb" on its thumb — the element that actually
// carries role="slider" — so every knob in the panel announced itself as "Thumb".
// The root's aria-label never reaches it; name the thumb directly. Vue only
// rewrites an attribute when its vnode value changes, so this sticks across renders.
const rootEl = ref<HTMLElement | null>(null)
function labelThumb() {
  rootEl.value?.querySelector('[role="slider"]')?.setAttribute('aria-label', props.ariaLabel ?? props.label)
}
onMounted(labelThumb)
onUpdated(labelThumb)
</script>

<template>
  <div ref="rootEl" class="group/slider flex flex-col gap-1.5">
    <div class="flex items-center justify-between gap-2">
      <span class="truncate text-[11px] font-medium text-muted transition-colors group-hover/slider:text-default">
        {{ label }}
      </span>
      <input
        v-if="editing"
        ref="inputEl"
        v-model="draft"
        type="text"
        inputmode="decimal"
        class="w-16 rounded-md border border-primary/60 bg-elevated px-1.5 py-0.5 text-center font-mono text-[11px] text-primary outline-none focus:ring-2 focus:ring-primary/25"
        :aria-label="ariaLabel ?? label"
        @blur="commit"
        @keydown.enter.prevent="commit"
        @keydown.escape.prevent.stop="editing = false"
      >
      <button
        v-else
        type="button"
        class="rounded-md bg-primary/10 px-2 py-0.5 font-mono text-[11px] tabular-nums text-primary transition-colors hover:bg-primary hover:text-inverted"
        :title="ariaLabel ?? label"
        @click="startEdit"
      >
        {{ display }}<span v-if="unit" class="opacity-70">{{ unit }}</span>
      </button>
    </div>
    <USlider
      :model-value="modelValue"
      :min="limit.min"
      :max="limit.max"
      :step="limit.step"
      size="sm"
      :aria-label="ariaLabel ?? label"
      :ui="{
        track: 'h-1.5 bg-accented/80',
        range: 'bg-linear-to-r from-primary/60 to-primary',
        thumb: 'size-3.5 bg-white shadow-md ring-[3px] ring-primary/30 transition-transform hover:scale-110 focus-visible:ring-primary/60'
      }"
      @update:model-value="onSlider"
    />
  </div>
</template>
