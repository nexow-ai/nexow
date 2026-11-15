<script setup lang="ts">
// One theme as a card: a miniature Nexow painted in THAT theme's own colours —
// its canvas and real pattern, two mini widgets in its up/down/accent palette,
// a side-panel strip, an accent pill — with the name underneath in the theme's
// own font and a light/dark split dot. The scene shows the half (light or dark)
// the app is currently in. The geometry (scene vars, surfaces, aurora wash)
// is computed in ~/themes/themeCard; this file only lays it out.
//
// Motion: none at rest and none on hover beyond a border tint (cards showing
// looks shouldn't wobble under the pointer). Becoming selected plays ONE ring
// pulse, skipped under prefers-reduced-motion.
import { isReactive } from 'vue'
import { themeCardScene, staticThemeCardScene, type ThemeGridItem } from '~/themes/themeCard'

const props = defineProps<{
  item: ThemeGridItem
  mode: 'light' | 'dark'
}>()

const emit = defineEmits<{
  select: [id: string]
}>()

const { t } = useI18n({ useScope: 'global' })

// A reactive look (a saved theme, or the live prefs of the one under edit) is
// derived fresh so the card repaints as it changes; a plain one (a built-in
// template) is static and comes from the scene cache.
const scene = computed(() => isReactive(props.item.prefs)
  ? themeCardScene(props.item.prefs, props.mode)
  : staticThemeCardScene(props.item.prefs, props.mode))
const locked = computed(() => !!props.item.tier?.locks)

// The pulse runs when the card BECOMES selected, never on mount.
const picked = ref(false)
watch(() => props.item.selected, (now, before) => {
  if (now && !before) picked.value = true
})

function activate() {
  if (props.item.tier?.locks) props.item.tier.onClick()
  else emit('select', props.item.id)
}

/** The sparkline is decoration — the colours are the point. */
const SPARK = '0,20 10,15 20,17 30,9 40,12 50,5 60,7'
const AREA = `${SPARK} 60,26 0,26`
const BARS: Array<{ h: number, up: boolean }> = [
  { h: 55, up: true }, { h: 80, up: true }, { h: 40, up: false }, { h: 95, up: true }, { h: 62, up: false }
]
</script>

<template>
  <div
    class="tc group"
    :class="{ 'tc--selected': item.selected, 'tc--picked': picked, 'tc--locked': locked }"
    :style="{ '--tc-accent': scene.accentHex, '--tc-on-accent': scene.onAccent }"
    @animationend="picked = false"
  >
    <button
      type="button"
      class="tc__hit"
      :style="scene.vars"
      :aria-label="item.label"
      :aria-pressed="!!item.selected"
      @click="activate()"
    >
      <span
        class="tc__scene canvas-grid"
        :class="`canvas-pattern--${scene.pattern}`"
        aria-hidden="true"
      >
        <span v-if="scene.aurora" class="tc__layer" :style="{ backgroundImage: scene.aurora }" />
        <span v-if="scene.pattern === 'noise'" class="tc__layer canvas-noise" />
        <span v-if="scene.vignette" class="tc__layer canvas-vignette" />

        <!-- Widget 1: a price line in the theme's up colour. -->
        <span
          class="tc__w tc__w1"
          :class="`tc__w--${scene.widget.surface}`"
          :style="{ background: scene.widget.background, borderColor: scene.widget.border, borderRadius: scene.widget.radius }"
        >
          <span class="tc__w-head">
            <span class="tc__line" :style="{ background: scene.widget.text, width: '34%' }" />
            <span class="tc__line" :style="{ background: scene.widget.up, width: '20%' }" />
          </span>
          <svg class="tc__spark" viewBox="0 0 60 26" preserveAspectRatio="none">
            <line x1="0" y1="14" x2="60" y2="14" :stroke="scene.widget.grid" stroke-width="0.6" vector-effect="non-scaling-stroke" />
            <polygon :points="AREA" :fill="scene.widget.up" fill-opacity="0.16" />
            <polyline
              :points="SPARK"
              fill="none"
              :stroke="scene.widget.up"
              stroke-width="1.5"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <span class="tc__dot" :style="{ background: scene.widget.accent }" />
        </span>

        <!-- Widget 2: up/down bars under a heading rule. -->
        <span
          class="tc__w tc__w2"
          :class="`tc__w--${scene.widget.surface}`"
          :style="{ background: scene.widget.background, borderColor: scene.widget.border, borderRadius: scene.widget.radius }"
        >
          <span class="tc__line" :style="{ background: scene.widget.text, width: '62%' }" />
          <span class="tc__bars" :style="{ borderColor: scene.widget.grid }">
            <span
              v-for="(bar, i) in BARS"
              :key="i"
              :style="{ height: `${bar.h}%`, background: bar.up ? scene.widget.up : scene.widget.down }"
            />
          </span>
        </span>

        <!-- Accent: the primary action and a tinted chip. -->
        <span class="tc__pill" :style="{ background: scene.accentFill, borderRadius: scene.pillRadius }" />
        <span class="tc__chip" :style="{ borderRadius: scene.pillRadius }" />

        <!-- The side panel, with its edge lit when the theme lights it. -->
        <span
          class="tc__panel"
          :class="{ 'tc__panel--glow': scene.panel.glow }"
          :style="{ background: scene.panel.background, borderLeftColor: scene.panel.border }"
        >
          <span v-if="scene.panel.beam" class="tc__beam" />
          <span class="tc__line tc__line--muted" style="width: 70%" />
          <span class="tc__line tc__line--muted" style="width: 50%" />
          <span class="tc__line tc__line--muted" style="width: 60%" />
        </span>
      </span>

      <span class="tc__foot">
        <span class="tc__name" :style="{ fontFamily: scene.font }">{{ item.label }}</span>
        <ThemesThemeSwatch :light="item.prefs.themes.light" :dark="item.prefs.themes.dark" size="sm" />
      </span>
    </button>

    <div
      v-if="item.selected || item.shared || item.dirty || item.tier"
      class="tc__badges"
    >
      <span v-if="item.selected" class="tc__check" aria-hidden="true">
        <UIcon name="i-lucide-check" class="size-2.5" />
      </span>
      <UTooltip v-if="item.shared" :text="t('themes.shared')">
        <span class="tc__pip bg-primary" />
      </UTooltip>
      <UTooltip v-if="item.dirty" :text="t('themes.unsavedShort')">
        <span class="tc__pip bg-warning" />
      </UTooltip>
      <UTooltip v-if="item.tier" :text="item.tier.label">
        <button
          type="button"
          class="tc__tier"
          :style="{ '--tier': item.tier.accent }"
          :aria-label="item.tier.label"
          @click.stop="item.tier!.onClick()"
        >
          <ThemesTierMark :tier="item.tier.mark" :size="9" :animated="false" />
          <UIcon v-if="locked" name="i-lucide-lock" class="size-2.5" />
        </button>
      </UTooltip>
    </div>

    <div
      v-if="item.menu"
      class="tc__menu opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
    >
      <UDropdownMenu :items="item.menu" :content="{ align: 'end' }">
        <button
          type="button"
          class="tc__menu-btn"
          :aria-label="t('themes.themeActions', { name: item.label })"
        >
          <UIcon name="i-lucide-ellipsis" class="size-3" />
        </button>
      </UDropdownMenu>
    </div>
  </div>
</template>

<style scoped>
/* Outer frame lives in the APP's colours (border, focus) so the grid reads as one
   surface; everything inside .tc__hit wears the card's own theme vars. */
.tc {
  position: relative;
  min-width: 0;
  border-radius: 0.625rem;
  border: 1px solid var(--ui-border);
  transition: border-color 0.15s, box-shadow 0.15s;
}
.tc:hover {
  border-color: var(--ui-border-accented);
}
.tc--selected,
.tc--selected:hover {
  border-color: var(--tc-accent);
  box-shadow: 0 0 0 1px var(--tc-accent);
}
.tc--picked {
  animation: tc-pick 0.6s ease-out 1;
}
@keyframes tc-pick {
  from { box-shadow: 0 0 0 1px var(--tc-accent), 0 0 0 1px color-mix(in srgb, var(--tc-accent) 60%, transparent); }
  to { box-shadow: 0 0 0 1px var(--tc-accent), 0 0 0 8px transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .tc--picked { animation: none; }
}

.tc__hit {
  display: flex;
  flex-direction: column;
  width: 100%;
  overflow: hidden;
  border-radius: calc(0.625rem - 1px);
  background: var(--ui-bg);
  text-align: left;
  cursor: pointer;
}
.tc__hit:focus-visible {
  outline: 2px solid var(--tc-accent);
  outline-offset: 2px;
}

.tc__scene {
  position: relative;
  display: block;
  aspect-ratio: 16 / 9;
  overflow: hidden;
}
.tc__layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

/* ── mini widgets ─────────────────────────────────────────────────────────── */
.tc__w {
  position: absolute;
  top: 12%;
  height: 52%;
  display: flex;
  flex-direction: column;
  gap: 8%;
  padding: 5% 6%;
  border: 1px solid;
  overflow: hidden;
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
}
.tc__w--outline,
.tc__w--glass {
  box-shadow: none;
}
.tc__w1 {
  left: 6%;
  width: 43%;
}
.tc__w2 {
  left: 53%;
  width: 26%;
}
.tc__w-head {
  display: flex;
  justify-content: space-between;
}
.tc__spark {
  flex: 1;
  width: 100%;
  min-height: 0;
}
.tc__dot {
  position: absolute;
  right: 6%;
  top: 30%;
  width: 4px;
  height: 4px;
  border-radius: 999px;
}
.tc__bars {
  flex: 1;
  display: flex;
  align-items: flex-end;
  gap: 12%;
  border-bottom: 1px solid;
}
.tc__bars > span {
  flex: 1;
  border-radius: 1px 1px 0 0;
}

.tc__line {
  display: block;
  height: 3px;
  flex-shrink: 0;
  border-radius: 999px;
}
.tc__line--muted {
  background: var(--ui-text-dimmed);
  opacity: 0.55;
}

/* ── accent ───────────────────────────────────────────────────────────────── */
.tc__pill,
.tc__chip {
  position: absolute;
  bottom: 12%;
  height: 10%;
  min-height: 5px;
}
.tc__pill {
  left: 6%;
  width: 24%;
}
.tc__chip {
  left: 33%;
  width: 14%;
  background: color-mix(in srgb, var(--ui-primary) 22%, transparent);
}

/* ── side panel ───────────────────────────────────────────────────────────── */
.tc__panel {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 14%;
  display: flex;
  flex-direction: column;
  gap: 9%;
  padding: 18% 14% 0;
  border-left: 1px solid;
}
.tc__panel--glow {
  box-shadow: -4px 0 12px -4px var(--tc-accent);
}
.tc__beam {
  position: absolute;
  left: -1px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: linear-gradient(to bottom, transparent 8%, #fff 34%, var(--tc-accent) 52%, transparent 86%);
}

/* ── footer ───────────────────────────────────────────────────────────────── */
.tc__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.375rem;
  padding: 0.375rem 0.5rem;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg-elevated);
}
.tc__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--ui-text-highlighted);
}

/* ── overlays (app colours) ───────────────────────────────────────────────── */
.tc__badges {
  position: absolute;
  left: 5px;
  top: 5px;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 3px;
}
.tc__check {
  display: grid;
  place-items: center;
  width: 0.875rem;
  height: 0.875rem;
  border-radius: 999px;
  background: var(--tc-accent);
  color: var(--tc-on-accent);
  box-shadow: 0 0 0 1.5px var(--ui-bg);
}
.tc__pip {
  display: block;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
  box-shadow: 0 0 0 1.5px var(--ui-bg);
}
.tc__tier {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 0.875rem;
  padding: 0 4px;
  border-radius: 999px;
  color: color-mix(in srgb, var(--tier) 80%, var(--ui-text-highlighted));
  background: color-mix(in srgb, var(--tier) 22%, var(--ui-bg));
  border: 1px solid color-mix(in srgb, var(--tier) 45%, transparent);
  cursor: pointer;
  transition: background-color 0.15s;
}
.tc__tier:hover {
  background: color-mix(in srgb, var(--tier) 34%, var(--ui-bg));
}

.tc__menu {
  position: absolute;
  right: 4px;
  top: 4px;
  z-index: 1;
}
/* Grid-centred so the lucide ellipsis sits dead middle — UButton's xs
   padding/gap fight a forced size-5 circle. */
.tc__menu-btn {
  display: grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--ui-bg-inverted);
  color: var(--ui-text-inverted);
  line-height: 0;
  cursor: pointer;
}
.tc__menu-btn:hover {
  opacity: 0.92;
}
.tc__menu-btn:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: 1px;
}
</style>
