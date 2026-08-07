<script setup lang="ts">
// The logo of whatever a shared link came from. Three rungs, best first:
//
//   1. the platform's brand mark, inlined from the shared registry (crisp at any
//      size, no network, works offline);
//   2. the site's OWN favicon, captured once by the unfurler — this is what gives
//      an ordinary web link a logo instead of a generic chain glyph;
//   3. a lucide glyph, tinted with the brand colour when we know one.
//
// A favicon that 404s (we guess /favicon.ico when a page declares none) falls
// through to rung 3 rather than leaving a broken image in the card.
import { linkProvider, linkProviderIcon, linkProviderMark } from '~/utils/community/linkProviders'

const props = withDefaults(defineProps<{
  provider?: string | null
  /** The site's favicon from the stored snapshot (https-gated on the way in). */
  iconUrl?: string | null
  size?: 'xs' | 'sm' | 'md' | 'lg'
  /** 'light' = sitting on a dark overlay (the chip over a poster). Marks that
   *  follow the surface would render near-black there in light theme, which is
   *  invisible — on that tone they go white instead. */
  tone?: 'auto' | 'light'
}>(), {
  provider: null,
  iconUrl: null,
  size: 'sm',
  tone: 'auto'
})

const SIZE_CLASS: Record<'xs' | 'sm' | 'md' | 'lg', string> = {
  xs: 'size-3',
  sm: 'size-3.5',
  md: 'size-4',
  lg: 'size-5'
}

const mark = computed(() => linkProviderMark(props.provider))
const tint = computed(() => linkProvider(props.provider)?.color)
const sizeClass = computed(() => SIZE_CLASS[props.size])
const inheritClass = computed(() => (props.tone === 'light' ? 'text-white' : 'text-highlighted'))

const iconBroken = ref(false)
watch(() => props.iconUrl, () => { iconBroken.value = false })
const showFavicon = computed(() => !mark.value && !!props.iconUrl && !iconBroken.value)
</script>

<template>
  <!-- A mark with no colour is black/white by design (X, TikTok, Threads): it
       follows the surface so it stays visible in both themes. -->
  <svg
    v-if="mark"
    :class="[sizeClass, 'shrink-0', mark.color ? '' : inheritClass]"
    :style="mark.color ? { color: mark.color } : undefined"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="mark.path" />
  </svg>

  <img
    v-else-if="showFavicon"
    :src="iconUrl!"
    :class="[sizeClass, 'shrink-0 rounded-[3px] object-contain']"
    alt=""
    loading="lazy"
    referrerpolicy="no-referrer"
    @error="iconBroken = true"
  >

  <UIcon
    v-else
    :name="linkProviderIcon(provider)"
    :class="[sizeClass, 'shrink-0', !tint && tone === 'light' ? 'text-white' : '']"
    :style="tint ? { color: tint } : undefined"
  />
</template>
