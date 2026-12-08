<script setup lang="ts">
// The icon where it's going to live: a phone home screen or a desktop dock, with the same
// pixels the install will upload. Below it, the same picture in each OS's mask, so nobody
// discovers after installing that their logo gets cut by a circle.
const props = defineProps<{
  /** The rendered icon, or null while it's being drawn. */
  icon: string | null
  name: string
  device: 'phone' | 'desktop'
}>()

const { t } = useI18n({ useScope: 'global' })

// Neutral neighbours, so the icon reads as one among others and not as a hero image.
const NEIGHBOURS = ['#3f3f46', '#52525b', '#27272a', '#71717a', '#3f3f46', '#27272a', '#52525b']

const shortLabel = computed(() => props.name.trim() || t('widget.install.defaultName'))
</script>

<template>
  <div class="flex flex-col items-center gap-4">
    <div
      v-if="device === 'phone'"
      class="install-phone relative w-52 overflow-hidden rounded-[2rem] border-4 border-neutral-800 p-4 pb-5 shadow-xl"
      aria-hidden="true"
    >
      <div class="mx-auto mb-4 h-1.5 w-14 rounded-full bg-black/50" />
      <div class="grid grid-cols-4 gap-x-2 gap-y-3">
        <span v-for="(tint, i) in NEIGHBOURS.slice(0, 3)" :key="i" class="aspect-square rounded-xl opacity-70" :style="{ background: tint }" />
        <div class="flex min-w-0 flex-col items-center gap-1">
          <img v-if="icon" :src="icon" alt="" class="install-pop aspect-square w-full rounded-xl object-cover shadow-md">
          <span v-else class="nexow-skeleton aspect-square w-full animate-pulse rounded-xl bg-white/20" />
          <span class="w-[150%] truncate text-center text-[9px] leading-tight font-medium text-white drop-shadow">{{ shortLabel }}</span>
        </div>
        <span v-for="(tint, i) in NEIGHBOURS.slice(3)" :key="`b${i}`" class="aspect-square rounded-xl opacity-70" :style="{ background: tint }" />
      </div>
      <div class="mt-5 flex justify-center gap-2 rounded-2xl bg-white/10 p-2">
        <span v-for="i in 4" :key="i" class="size-7 rounded-lg bg-white/25" />
      </div>
    </div>

    <div
      v-else
      class="install-desktop relative flex h-44 w-72 items-end justify-center overflow-hidden rounded-xl border border-default p-3 shadow-xl"
      aria-hidden="true"
    >
      <div class="flex items-end gap-2 rounded-2xl border border-white/15 bg-white/15 px-3 py-2 backdrop-blur">
        <span class="size-9 rounded-lg bg-white/25" />
        <span class="size-9 rounded-lg bg-white/25" />
        <div class="relative">
          <img v-if="icon" :src="icon" alt="" class="install-pop size-12 rounded-xl object-cover shadow-lg">
          <span v-else class="nexow-skeleton block size-12 animate-pulse rounded-xl bg-white/25" />
          <span class="absolute -top-6 left-1/2 max-w-40 -translate-x-1/2 truncate rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] whitespace-nowrap text-white">{{ shortLabel }}</span>
        </div>
        <span class="size-9 rounded-lg bg-white/25" />
      </div>
    </div>

    <div class="flex items-center gap-4" :aria-label="t('widget.install.shapes')">
      <div v-for="shape in (['squircle', 'circle', 'square'] as const)" :key="shape" class="flex flex-col items-center gap-1">
        <span class="install-shape block size-9 overflow-hidden bg-elevated" :class="`install-shape--${shape}`">
          <img v-if="icon" :src="icon" alt="" class="size-full scale-[1.12] object-cover">
        </span>
        <span class="text-[10px] text-muted">{{ t(`widget.install.shape.${shape}`) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.install-phone { background: linear-gradient(160deg, #312e81, #0f172a 60%, #134e4a); }
.install-desktop { background: linear-gradient(135deg, #1e3a8a, #0f172a 55%, #4c1d95); }
.install-shape--squircle { border-radius: 26%; }
.install-shape--circle { border-radius: 50%; }
.install-shape--square { border-radius: 12%; }
.install-pop { animation: install-pop .32s cubic-bezier(.2, 1.4, .4, 1); }
@keyframes install-pop {
  from { transform: scale(.82); opacity: .4; }
  to { transform: scale(1); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .install-pop { animation: none; }
}
</style>
