<script setup lang="ts">
// A swatch button that opens Nuxt UI's UColorPicker in a popover, with an
// optional hex field and a clear-to-null (Auto) affordance. `null` means unset.
import { isHex } from '~/utils/appearance/colorRamp'

const props = defineProps<{
  modelValue: string | null
  fallback?: string
  clearable?: boolean
  swatchClass?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [string | null] }>()

const open = ref(false)
const seed = () => props.modelValue ?? props.fallback ?? '#000000'
const norm = (s: string) => s.trim().replace(/^#?/, '#').toLowerCase()

// The color area always yields a valid hex, so it writes straight through.
const pickerModel = computed({
  get: seed,
  set: (v: string) => emit('update:modelValue', v)
})

// The hex text field is free-form. Keep a local buffer so typing isn't fought,
// and only commit when it parses as a hex — so the bound value never holds an
// invalid color (which would silently render as the default accent). External
// changes (color area, clear, reopen) reseed the buffer without re-emitting, but
// not while the buffer already normalises to the committed value (so we don't
// clobber an in-progress entry); an invalid buffer reverts on blur.
const hexText = ref(seed())
watch([() => props.modelValue, open], () => {
  const s = seed()
  if (isHex(hexText.value) && norm(hexText.value) === props.modelValue) return
  hexText.value = s
})
function onHexInput(v: string | number) {
  const s = String(v)
  hexText.value = s
  if (isHex(s) && norm(s) !== props.modelValue) emit('update:modelValue', norm(s))
}
function revertHex() { if (!isHex(hexText.value)) hexText.value = seed() }
</script>

<template>
  <div class="flex items-center gap-1.5">
    <UPopover v-model:open="open">
      <UTooltip :text="modelValue ?? $t('settings.appearance.auto')">
        <button
          type="button"
          class="grid size-5 place-items-center rounded border border-default"
          :class="swatchClass"
          :style="{ backgroundColor: modelValue ?? 'transparent' }"
          :aria-label="modelValue ? $t('settings.appearance.changeColor') : $t('settings.appearance.setColor')"
        >
          <UIcon v-if="!modelValue" name="i-lucide-plus" class="size-3 text-dimmed" />
        </button>
      </UTooltip>
      <template #content>
        <div class="flex flex-col gap-2 p-2">
          <UColorPicker v-model="pickerModel" size="md" />
          <UInput
            :model-value="hexText"
            size="xs"
            class="w-full font-mono"
            @update:model-value="onHexInput"
            @blur="revertHex"
          />
        </div>
      </template>
    </UPopover>
    <UButton
      v-if="clearable && modelValue !== null"
      icon="i-lucide-x"
      size="3xs"
      color="neutral"
      variant="ghost"
      square
      :aria-label="$t('settings.appearance.resetToAuto')"
      @click="emit('update:modelValue', null)"
    />
  </div>
</template>
