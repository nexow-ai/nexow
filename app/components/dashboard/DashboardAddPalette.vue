<script setup lang="ts">
// The "what do you want to add" composition: the branded widget CTA, the
// starters that open the chat, and one chip per board element. Two surfaces
// show it — the empty screen, and the toolbar's quick-insert flash over a live
// screen (DashboardQuickInsert) — so it lives in one component rather than
// being copied into both.
//
// It only asks; the host does the inserting (placement, media upload and the
// auto-edit handoff are canvas-scoped), so both surfaces share the look and
// neither duplicates the behaviour.
import { BOARD_INSERT_MENU, type BoardElementKind } from '~/utils/dashboard/boardElement'
import { pickRandom, SCENE_COLORS } from '~/utils/dashboard/chartScenes'

const PALETTE_INSERTS = BOARD_INSERT_MENU.filter((i) => !i.menuOnly)

/** A blank widget whose chat opens immediately (camera), its URL form (website) or a
 *  File widget (spreadsheet/document on a blank file, pdf/audio on a picked one) — the
 *  shape chips insert a board element instead, and "Add a widget" lands on the welcome hero. */
export type PaletteStarter = 'camera' | 'website' | 'spreadsheet' | 'document' | 'pdf' | 'audio'

const STARTERS: { kind: PaletteStarter; icon: string }[] = [
  { kind: 'camera', icon: 'i-lucide-camera' },
  { kind: 'website', icon: 'i-lucide-globe' },
  { kind: 'spreadsheet', icon: 'i-lucide-table' },
  { kind: 'document', icon: 'i-lucide-file-text' },
  { kind: 'pdf', icon: 'i-lucide-file-type' }
]

withDefaults(defineProps<{
  /** Line above the CTA. Empty string renders no line. */
  hint?: string
  /** Locked screen: keep the hint, drop the actions (nothing can be added). */
  locked?: boolean
}>(), { hint: '', locked: false })

defineEmits<{
  addWidget: []
  insert: [BoardElementKind]
  start: [PaletteStarter]
  /** Generate an image/video with the user's Higgsfield key (the host opens it). */
  generate: []
}>()

const { t } = useI18n({ useScope: 'global' })

// Random accent pair per mount — same trick as EmptyHero, so the first click on
// a blank screen feels like the start of a widget, not a toolbar. The pool is
// the shared scene library's (one list for orbs, scenes and this gradient).
const cta = { from: pickRandom(SCENE_COLORS), to: pickRandom(SCENE_COLORS) }

// The CTA's glow breathes while it is new (an intro after the palette appears) and while
// the pointer is on it; at rest it holds its pose. A blurred layer scaling forever behind
// every empty screen's palette was measurable on the main thread at rest (~2%).
const INTRO_MS = 12_000
const intro = ref(true)
let introTimer: ReturnType<typeof setTimeout> | null = null
onMounted(() => { introTimer = setTimeout(() => { intro.value = false; introTimer = null }, INTRO_MS) })
onBeforeUnmount(() => { if (introTimer) clearTimeout(introTimer) })
</script>

<template>
  <div class="add-palette flex flex-col items-center gap-4 text-center">
    <p v-if="hint" class="add-palette__hint text-sm text-muted">{{ hint }}</p>

    <div v-if="!locked" class="flex max-w-lg flex-col items-center gap-3">
      <div
        class="add-palette-cta"
        :data-intro="intro ? '' : undefined"
        :style="{ '--add-palette-from': cta.from, '--add-palette-to': cta.to }"
      >
        <span class="add-palette-cta__glow" aria-hidden="true" />
        <!-- The window graphic is its own control: the same action as the pill
             under it, so a click on the drawing (or the plus) adds a widget. -->
        <button
          type="button"
          class="add-palette-cta__frame"
          :aria-label="t('widget.addAWidget')"
          @click="$emit('addWidget')"
        >
          <span class="add-palette-cta__chrome">
            <span class="add-palette-cta__dot" />
            <span class="add-palette-cta__dot" />
            <span class="add-palette-cta__dot" />
          </span>
          <span class="add-palette-cta__mosaic">
            <span class="add-palette-cta__tile add-palette-cta__tile--a" />
            <span class="add-palette-cta__tile add-palette-cta__tile--b" />
            <span class="add-palette-cta__tile add-palette-cta__tile--c" />
          </span>
          <span class="add-palette-cta__plus">
            <UIcon name="i-lucide-plus" class="size-5" />
          </span>
        </button>
        <button
          type="button"
          class="add-palette-cta__label"
          @click="$emit('addWidget')"
        >
          <UIcon name="i-lucide-sparkles" class="size-3.5 shrink-0 opacity-90" />
          {{ t('widget.addAWidget') }}
        </button>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-1.5">
        <UButton
          v-for="{ kind, icon } in STARTERS"
          :key="kind"
          :icon="icon"
          size="sm"
          color="neutral"
          variant="soft"
          :label="t(`widget.paletteStarter.${kind}`)"
          @click="$emit('start', kind)"
        />
        <template v-for="{ kind, icon } in PALETTE_INSERTS" :key="kind">
          <UButton
            :icon="icon"
            size="sm"
            color="neutral"
            variant="soft"
            :label="t(`widget.board.${kind}`)"
            @click="$emit('insert', kind)"
          />
          <!-- Audio sits with the media chips but lands as a File widget (an MP3 player). -->
          <UButton
            v-if="kind === 'video'"
            icon="i-lucide-music"
            size="sm"
            color="neutral"
            variant="soft"
            :label="t('widget.paletteStarter.audio')"
            @click="$emit('start', 'audio')"
          />
        </template>
        <UButton
          icon="i-lucide-wand-sparkles"
          size="sm"
          color="neutral"
          variant="soft"
          :label="t('widget.board.generate')"
          @click="$emit('generate')"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.add-palette__hint {
  animation: add-palette-rise 0.55s cubic-bezier(0.22, 1, 0.36, 1) 0.06s both;
}

.add-palette-cta {
  position: relative;
  display: flex;
  width: min(100%, 15.5rem);
  flex-direction: column;
  align-items: stretch;
  gap: 0.75rem;
  text-align: center;
  animation: add-palette-rise 0.55s cubic-bezier(0.22, 1, 0.36, 1) 0.12s both;
}

.add-palette-cta__frame:focus,
.add-palette-cta__label:focus {
  outline: none;
}

.add-palette-cta__glow {
  position: absolute;
  inset: 8% 12% 22%;
  border-radius: 1.5rem;
  background:
    radial-gradient(
      circle at 30% 35%,
      color-mix(in srgb, var(--add-palette-from) 55%, transparent),
      transparent 62%
    ),
    radial-gradient(
      circle at 72% 68%,
      color-mix(in srgb, var(--add-palette-to) 50%, transparent),
      transparent 60%
    );
  filter: blur(22px);
  opacity: 0.55;
  pointer-events: none;
  animation: add-palette-glow 5.5s ease-in-out infinite;
}
/* See `intro` in the script: breathing only while new or hovered. */
.add-palette-cta:not(:hover):not(:focus-within):not([data-intro]) .add-palette-cta__glow {
  animation-play-state: paused;
}

.add-palette-cta__frame {
  position: relative;
  display: flex;
  width: 100%;
  aspect-ratio: 16 / 11;
  flex-direction: column;
  margin: 0;
  padding: 0;
  overflow: hidden;
  font: inherit;
  color: inherit;
  cursor: pointer;
  border-radius: 1rem;
  border: 1px solid transparent;
  background:
    linear-gradient(
      color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent),
      color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--add-palette-from), var(--add-palette-to)) border-box;
  box-shadow:
    0 18px 40px -28px color-mix(in srgb, var(--add-palette-from) 70%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 8%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition:
    transform 0.22s cubic-bezier(0.22, 1, 0.36, 1),
    box-shadow 0.22s ease,
    border-color 0.22s ease;
}

.add-palette-cta__frame:hover,
.add-palette-cta__frame:focus-visible {
  transform: translateY(-2px) scale(1.015);
  box-shadow:
    0 24px 48px -26px color-mix(in srgb, var(--add-palette-to) 75%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 10%, transparent);
}

.add-palette-cta__frame:focus-visible {
  box-shadow:
    0 0 0 2px color-mix(in oklch, var(--ui-bg) 80%, transparent),
    0 0 0 4px color-mix(in srgb, var(--add-palette-from) 70%, transparent),
    0 24px 48px -26px color-mix(in srgb, var(--add-palette-to) 75%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 10%, transparent);
}

.add-palette-cta__chrome {
  display: flex;
  align-items: center;
  gap: 0.28rem;
  border-bottom: 1px solid color-mix(in oklch, var(--ui-border) 80%, transparent);
  background: color-mix(in oklch, var(--ui-bg) 35%, transparent);
  padding: 0.45rem 0.65rem;
}

.add-palette-cta__dot {
  width: 0.35rem;
  height: 0.35rem;
  border-radius: 999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
}

.add-palette-cta__dot:first-child {
  background: color-mix(in srgb, var(--add-palette-from) 70%, #fff);
}

.add-palette-cta__mosaic {
  position: relative;
  display: grid;
  flex: 1;
  grid-template-columns: 1.15fr 0.85fr;
  grid-template-rows: 1fr 0.85fr;
  gap: 0.35rem;
  padding: 0.55rem;
}

.add-palette-cta__tile {
  border-radius: 0.45rem;
  background: color-mix(in oklch, var(--ui-bg-accented) 70%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-border) 70%, transparent);
}

.add-palette-cta__tile--a {
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--add-palette-from) 28%, transparent),
    color-mix(in oklch, var(--ui-bg-accented) 55%, transparent)
  );
}

.add-palette-cta__tile--b {
  background: linear-gradient(
    160deg,
    color-mix(in srgb, var(--add-palette-to) 32%, transparent),
    color-mix(in oklch, var(--ui-bg-accented) 50%, transparent)
  );
}

.add-palette-cta__tile--c {
  grid-column: 1 / -1;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--add-palette-from) 18%, transparent),
    color-mix(in srgb, var(--add-palette-to) 22%, transparent),
    color-mix(in oklch, var(--ui-bg-accented) 45%, transparent)
  );
}

.add-palette-cta__plus {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: #fff;
}

.add-palette-cta__plus :deep(svg) {
  filter: drop-shadow(0 2px 8px color-mix(in srgb, var(--add-palette-from) 55%, transparent));
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

.add-palette-cta__frame:hover .add-palette-cta__plus :deep(svg),
.add-palette-cta__frame:focus-visible .add-palette-cta__plus :deep(svg) {
  transform: scale(1.12) rotate(90deg);
}

.add-palette-cta__plus::before {
  content: '';
  position: absolute;
  width: 2.6rem;
  height: 2.6rem;
  border-radius: 999px;
  background:
    linear-gradient(
      135deg,
      color-mix(in srgb, var(--add-palette-from) 88%, #111),
      color-mix(in srgb, var(--add-palette-to) 88%, #111)
    );
  box-shadow:
    0 10px 24px -12px color-mix(in srgb, var(--add-palette-from) 80%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 22%, transparent);
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

.add-palette-cta__frame:hover .add-palette-cta__plus::before,
.add-palette-cta__frame:focus-visible .add-palette-cta__plus::before {
  transform: scale(1.06);
}

.add-palette-cta__plus :deep(.iconify),
.add-palette-cta__plus :deep(svg) {
  position: relative;
  z-index: 1;
}

.add-palette-cta__label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  align-self: center;
  margin: 0;
  cursor: pointer;
  font-family: inherit;
  border-radius: 999px;
  border: 1px solid transparent;
  padding: 0.45rem 0.95rem;
  font-size: 0.8125rem;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: #fff;
  background:
    linear-gradient(
      color-mix(in srgb, var(--add-palette-from) 18%, transparent),
      color-mix(in srgb, var(--add-palette-to) 18%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--add-palette-from), var(--add-palette-to)) border-box;
  box-shadow: 0 10px 24px -16px color-mix(in srgb, var(--add-palette-to) 85%, transparent);
  transition:
    background 0.18s ease,
    transform 0.18s ease,
    box-shadow 0.18s ease;
}

.add-palette-cta__label:hover,
.add-palette-cta__label:focus-visible {
  transform: translateY(-1px);
  background:
    linear-gradient(
      color-mix(in srgb, var(--add-palette-from) 30%, transparent),
      color-mix(in srgb, var(--add-palette-to) 30%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--add-palette-from), var(--add-palette-to)) border-box;
  box-shadow: 0 14px 28px -14px color-mix(in srgb, var(--add-palette-from) 90%, transparent);
}

@keyframes add-palette-rise {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes add-palette-glow {
  0%,
  100% {
    opacity: 0.45;
    transform: scale(0.96) translateY(2px);
  }
  50% {
    opacity: 0.7;
    transform: scale(1.04) translateY(-2px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .add-palette__hint,
  .add-palette-cta,
  .add-palette-cta__glow {
    animation: none !important;
  }

  .add-palette-cta__frame,
  .add-palette-cta__plus :deep(svg),
  .add-palette-cta__plus::before,
  .add-palette-cta__label {
    transition: none !important;
  }
}
</style>
