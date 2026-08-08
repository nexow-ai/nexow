<script setup lang="ts">
// A miniature Nexow at the top of the editor: canvas, pattern, vignette, aurora,
// two widget boxes, a toast and a primary button — repainting live as you edit.
//
// The whole point is that it is NOT a mock-up. Every surface here wears the REAL
// class the app wears (`canvas-grid`, `canvas-pattern--*`, `canvas-vignette`,
// `canvas-aurora__blob`, `widget-shell`, `toast-glass`, `bg-primary`), so the
// stylesheet the apply layer just emitted paints it exactly as it paints the app.
// A preview that re-implemented the look would drift from it the first time a
// pattern changed; this one cannot. Hovering a mini widget even runs the real
// hover rule, so Widgets → Hover is something you feel rather than read.
//
// It renders the GATED prefs — the truth about what will actually appear. When
// the saved look reaches above the account's plan, the ribbon says so instead of
// letting the stage quietly disagree with the picker above it.
import { useAppearance, requiredTier, CANVAS_PATTERN_SCALES } from '~/composables/settings/useAppearance'
import { widgetColorsFor } from '~/widgets/theme'
import { TIER_LOOKS } from '~/themes/tiers'

const { prefs, effectivePrefs, activeKey } = useAppearance()
const { has, promptUpgrade } = usePremiumUi()
const { t } = useI18n({ useScope: 'global' })

const open = ref(true)

const shown = computed(() => effectivePrefs.value)
/** The stage is ~1/5 of the canvas, so the pattern cell scales with it — a 48px
 *  grid at full size has to read as a grid here too, not as one empty square. */
const cell = computed(() => `${Math.max(4, Math.round(CANVAS_PATTERN_SCALES[shown.value.canvasPatternScale] / 2.6))}px`)

const widgetColors = computed(() => widgetColorsFor(
  prefs.value.themes[activeKey.value], activeKey.value === 'dark'
))

/** A sparkline, drawn once — the shape is decoration, the COLOURS are the point. */
const SPARK = '0,22 12,15 24,18 36,8 48,12 60,3'

// What this look needs vs what the account has. Only surfaces when they differ,
// so an entitled editor never carries an upsell.
const needed = computed(() => requiredTier(prefs.value))
const overReach = computed(() => needed.value !== 'free' && !has(needed.value))
const neededName = computed(() => t(`themes.editor.tier.${needed.value}`))
</script>

<template>
  <div class="px-2 pt-2">
    <div class="mb-1 flex items-center justify-between gap-2 px-1">
      <button
        type="button"
        class="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed transition hover:text-muted"
        :aria-expanded="open"
        @click="open = !open"
      >
        <UIcon :name="open ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3" />
        {{ t('themes.editor.preview.title') }}
      </button>
      <span class="text-[10px] text-dimmed">{{ t('themes.editor.preview.hint') }}</span>
    </div>

    <div v-if="open" class="relative overflow-hidden rounded-lg border border-default">
      <!-- The canvas, wearing exactly what the real canvas wears. -->
      <div
        class="stage canvas-grid relative"
        :class="`canvas-pattern--${shown.canvasPattern}`"
        :style="{ '--nexow-canvas-cell': cell }"
      >
        <div v-if="shown.canvasAurora" class="pointer-events-none absolute inset-0 overflow-hidden">
          <div class="canvas-aurora__blob canvas-aurora__blob--a" />
          <div class="canvas-aurora__blob canvas-aurora__blob--b" />
        </div>
        <div v-if="shown.canvasPattern === 'noise'" class="canvas-noise pointer-events-none absolute inset-0" />
        <div v-if="shown.canvasVignette !== 'off'" class="canvas-vignette pointer-events-none absolute inset-0" />

        <div class="relative flex h-full items-stretch gap-2 p-2">
          <!-- Widget box 1: the palette the widget runtime is handed. -->
          <div
            class="widget-shell flex min-w-0 flex-1 flex-col overflow-hidden border border-default bg-elevated/70 shadow-sm backdrop-blur-sm"
            :style="{ borderRadius: 'var(--nexow-widget-radius, 0.75rem)', backgroundColor: widgetColors.background }"
          >
            <div class="flex items-center justify-between px-1.5 py-1">
              <span class="text-[8px] font-medium" :style="{ color: widgetColors.text }">BTC</span>
              <span class="text-[8px] font-bold" :style="{ color: widgetColors.up }">+2.4%</span>
            </div>
            <svg class="h-full w-full" viewBox="0 0 60 26" preserveAspectRatio="none" aria-hidden="true">
              <line x1="0" y1="13" x2="60" y2="13" :stroke="widgetColors.grid" stroke-width="0.4" />
              <polyline :points="SPARK" fill="none" :stroke="widgetColors.up" stroke-width="1.6" vector-effect="non-scaling-stroke" />
              <circle cx="60" cy="3" r="1.6" :fill="widgetColors.accent" />
            </svg>
          </div>

          <!-- Widget box 2: type, so fonts / tracking / density are visible. -->
          <div
            class="widget-shell flex min-w-0 flex-1 flex-col justify-center gap-1 overflow-hidden border border-default bg-elevated/70 px-2 shadow-sm backdrop-blur-sm"
            :style="{ borderRadius: 'var(--nexow-widget-radius, 0.75rem)' }"
          >
            <p class="truncate text-[10px] font-semibold text-highlighted">{{ t('themes.editor.preview.heading') }}</p>
            <p class="truncate text-[8px] text-muted">{{ t('themes.editor.preview.body') }}</p>
            <div class="flex items-center gap-1">
              <span class="rounded bg-primary px-1.5 py-0.5 text-[8px] font-medium text-inverted">
                {{ t('themes.editor.preview.action') }}
              </span>
              <span class="rounded bg-primary/15 px-1.5 py-0.5 text-[8px] font-medium text-primary">
                {{ t('themes.editor.preview.chip') }}
              </span>
            </div>
          </div>
        </div>

        <!-- A toast, so Glass and the Toast domain show without firing one. -->
        <div class="toast-glass pointer-events-none absolute bottom-1.5 right-1.5 flex items-center gap-1 bg-transparent px-2 py-1">
          <span class="size-1.5 rounded-full bg-primary" />
          <span class="text-[8px] font-medium text-highlighted">{{ t('themes.editor.preview.toast') }}</span>
        </div>
      </div>

      <!-- The stage shows what RENDERS; when the saved look outruns the plan, say
           so here rather than letting the preview silently contradict the picker. -->
      <button
        v-if="overReach"
        type="button"
        class="over-reach"
        :style="{ '--tier': TIER_LOOKS[needed].accent }"
        @click="promptUpgrade()"
      >
        <ThemesTierMark :tier="needed" :size="10" />
        {{ t('themes.editor.preview.gated', { tier: neededName }) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.stage {
  height: 104px;
}

/* The aurora blobs are sized for a full canvas; at stage scale they'd be one
   flat wash, so the blur comes down with the box. */
.stage .canvas-aurora__blob {
  filter: blur(18px);
}

.over-reach {
  position: absolute;
  left: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 600;
  color: color-mix(in oklch, var(--tier) 72%, var(--ui-text-highlighted));
  background: color-mix(in oklch, var(--tier) 16%, var(--ui-bg));
  border: 1px solid color-mix(in oklch, var(--tier) 40%, transparent);
  cursor: pointer;
}
.over-reach:hover {
  background: color-mix(in oklch, var(--tier) 26%, var(--ui-bg));
}
</style>
