<script setup lang="ts">
import ColorPopover from '~/components/settings/appearance/ColorPopover.vue'
import { PALETTES, PALETTE_HEX } from '~/composables/settings/useAppearance'

const model = defineModel<string | null>({ required: true })

function pickPalette(name: keyof typeof PALETTE_HEX) {
  model.value = PALETTE_HEX[name]
}

function isPalette(hex: string | null, name: keyof typeof PALETTE_HEX): boolean {
  return hex === PALETTE_HEX[name]
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5">
    <UTooltip v-for="name in PALETTES" :key="name" :text="name">
      <button
        type="button"
        class="size-5 rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
        :class="isPalette(model, name) ? 'ring-1 ring-primary' : 'hover:scale-110'"
        :style="{ backgroundColor: PALETTE_HEX[name] }"
        :aria-label="name"
        :aria-pressed="isPalette(model, name)"
        @click="pickPalette(name)"
      />
    </UTooltip>
    <ColorPopover v-model="model" clearable :fallback="PALETTE_HEX.teal" />
  </div>
</template>
