<script setup lang="ts">
// The Copilot composer's controls: a bar (panel toggle, local clock, Compact, and the
// ring saying how full the next request is) over a collapsible panel of tool toggles,
// the CRT skin and the reasoning dial. CopilotChatTab owns the thread and compacting.
import type { CopilotPrefs, CopilotReasoningLevel } from '~/composables/copilot/useCopilotPrefs'
import { copilotContextLimit } from '~/copilot/copilotContract'
import { COPILOT_COMPACT_AUTO, COPILOT_COMPACT_WARN } from '~/copilot/copilotContext'
import { formatTokens } from '~/codegen/usage'

const props = defineProps<{
  prefs: CopilotPrefs
  model: string
  contextTokens: number
  contextRatio: number
  /** Epoch ms for the clock (CopilotChatTab ticks it only while the panel is open). */
  now: number
  showCompact: boolean
  compacting: boolean
  streaming: boolean
}>()

const emit = defineEmits<{ compact: [] }>()

const { toggle, setReasoning, toggleControlsOpen } = useCopilotPrefs()
const { kbdsFor } = useShortcutConfig()
const { copilotCrt } = useCopilotPanel()
const { t, locale } = useI18n({ useScope: 'global' })

const toolToggles = computed(() => [
  { key: 'connectorsEnabled' as const, icon: 'i-lucide-plug', on: props.prefs.connectorsEnabled, label: t('copilot.controls.connectors'), hint: t('copilot.controls.connectorsHint'), kbds: kbdsFor('copilot-toggle-connectors') },
  { key: 'widgetsEnabled' as const, icon: 'i-lucide-layout-dashboard', on: props.prefs.widgetsEnabled, label: t('copilot.controls.widgets'), hint: t('copilot.controls.widgetsHint'), kbds: kbdsFor('copilot-toggle-widgets') },
  { key: 'webSearch' as const, icon: 'i-lucide-globe', on: props.prefs.webSearch, label: t('copilot.controls.web'), hint: t('copilot.controls.webHint'), kbds: kbdsFor('copilot-toggle-web') },
  { key: 'tradingEnabled' as const, icon: 'i-lucide-trending-up', on: props.prefs.tradingEnabled, label: t('copilot.controls.trading'), hint: t('copilot.controls.tradingHint'), kbds: kbdsFor('copilot-toggle-trading') },
  { key: 'appEnabled' as const, icon: 'i-lucide-app-window', on: props.prefs.appEnabled, label: t('copilot.controls.app'), hint: t('copilot.controls.appHint'), kbds: kbdsFor('copilot-toggle-app') }
])

const controlsKbds = computed(() => kbdsFor('copilot-toggle-controls'))
const crtKbds = computed(() => kbdsFor('copilot-toggle-crt'))

const reasoningLevels = computed(() => [
  { value: 'fast' as CopilotReasoningLevel, label: t('copilot.controls.reasoningFast'), hint: t('copilot.controls.reasoningFastHint'), kbds: kbdsFor('copilot-reasoning-fast') },
  { value: 'balanced' as CopilotReasoningLevel, label: t('copilot.controls.reasoningBalanced'), hint: t('copilot.controls.reasoningBalancedHint'), kbds: kbdsFor('copilot-reasoning-balanced') },
  { value: 'deep' as CopilotReasoningLevel, label: t('copilot.controls.reasoningDeep'), hint: t('copilot.controls.reasoningDeepHint'), kbds: kbdsFor('copilot-reasoning-deep') }
])

const CONTEXT_RING_R = 8
const CONTEXT_RING_C = 2 * Math.PI * CONTEXT_RING_R

const contextLimit = computed(() => copilotContextLimit(props.model))
const contextRingDash = computed(() => {
  const filled = CONTEXT_RING_C * props.contextRatio
  return `${filled} ${CONTEXT_RING_C - filled}`
})
// Amber once the Compact button appears, red once the next send folds the thread by
// itself — the ring is the only warning either is coming.
const contextRingTone = computed(() =>
  props.contextRatio >= COPILOT_COMPACT_AUTO
    ? 'is-critical'
    : props.contextRatio >= COPILOT_COMPACT_WARN
      ? 'is-warning'
      : ''
)

// The ring reads as a number, not a letter: how full the request is, which is the one
// thing the badge exists to say. The reasoning dial it used to show is still in the
// tooltip and is a pressed pill in the panel below.
const contextPct = computed(() => Math.round(props.contextRatio * 100))
const contextLevelLabel = computed(() =>
  reasoningLevels.value.find((l) => l.value === props.prefs.reasoningLevel)?.label ?? props.prefs.reasoningLevel
)
const contextBadgeTip = computed(() =>
  t('copilot.controls.contextTip', {
    level: contextLevelLabel.value,
    used: formatTokens(props.contextTokens),
    limit: formatTokens(contextLimit.value),
    pct: Math.round(props.contextRatio * 100)
  })
)

const compactTip = computed(() => `${t('copilot.controls.compact')} — ${t('copilot.controls.compactHint')}`)

function beforeControlsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = '0'
  node.style.opacity = '0'
}

function controlsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
}

function afterControlsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = 'auto'
}

function beforeControlsLeave(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
}

function controlsLeave(el: Element) {
  const node = el as HTMLElement
  requestAnimationFrame(() => {
    node.style.height = '0'
    node.style.opacity = '0'
  })
}

// Built once per locale, not once per tick: constructing an Intl.DateTimeFormat is the
// expensive half (locale negotiation), and this ran every second forever.
const clockFormat = computed(() => new Intl.DateTimeFormat(locale.value, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
}))
const localClock = computed(() => clockFormat.value.format(props.now))

const localClockIso = computed(() => new Date(props.now).toISOString())
</script>

<template>
  <div class="mt-2">
    <div class="controls-bar w-full">
      <UTooltip :text="$t('copilot.controls.label')" :kbds="controlsKbds">
        <button
          type="button"
          class="controls-bar-start"
          :aria-expanded="prefs.controlsOpen"
          @click="toggleControlsOpen()"
        >
          <UIcon
            name="i-lucide-sliders-horizontal"
            class="size-3.5 shrink-0"
          />
          <span>{{ $t('copilot.controls.label') }}</span>
          <UIcon
            name="i-lucide-chevron-down"
            class="controls-chevron size-3 shrink-0 text-dimmed"
            :class="{ 'controls-chevron-open': prefs.controlsOpen }"
          />
        </button>
      </UTooltip>
      <span class="controls-bar-end">
        <!-- A skin, not a tool: an icon in the bar, apart from the tool row. -->
        <UTooltip :text="copilotCrt ? $t('copilot.crtOn') : $t('copilot.crtOff')" :kbds="crtKbds">
          <button
            type="button"
            class="crt-toggle"
            :class="{ 'crt-toggle-on': copilotCrt }"
            :aria-pressed="copilotCrt"
            :aria-label="$t('copilot.crtMode')"
            @click="copilotCrt = !copilotCrt"
          >
            <UIcon name="i-lucide-scan-line" class="size-3.5" />
          </button>
        </UTooltip>
        <time
          class="controls-bar-clock font-mono tabular-nums"
          :datetime="localClockIso"
        >{{ localClock }}</time>
        <!-- Beside the meter, because it is what the meter is FOR: the number says
             the thread is getting expensive, and this is the thing to do about it. -->
        <UTooltip v-if="showCompact" :text="compactTip">
          <button
            type="button"
            class="context-compact"
            :disabled="compacting || streaming"
            :aria-label="$t('copilot.controls.compact')"
            @click="emit('compact')"
          >
            <UIcon
              :name="compacting ? 'i-lucide-loader-2' : 'i-lucide-fold-vertical'"
              class="size-3"
              :class="{ 'animate-spin': compacting }"
            />
          </button>
        </UTooltip>
        <UTooltip :text="contextBadgeTip">
          <span class="context-badge" :class="contextRingTone" :aria-label="contextBadgeTip">
            <svg class="context-badge-ring" viewBox="0 0 20 20" aria-hidden="true">
              <circle
                class="context-badge-track"
                cx="10"
                cy="10"
                :r="CONTEXT_RING_R"
                fill="none"
                stroke-width="2"
              />
              <circle
                class="context-badge-fill"
                cx="10"
                cy="10"
                :r="CONTEXT_RING_R"
                fill="none"
                stroke-width="2"
                stroke-linecap="round"
                :stroke-dasharray="contextRingDash"
                transform="rotate(-90 10 10)"
              />
            </svg>
            <span class="context-badge-level font-mono tabular-nums">{{ contextPct }}</span>
          </span>
        </UTooltip>
      </span>
    </div>

    <Transition
      name="controls-panel"
      @before-enter="beforeControlsEnter"
      @enter="controlsEnter"
      @after-enter="afterControlsEnter"
      @before-leave="beforeControlsLeave"
      @leave="controlsLeave"
    >
      <!-- Two labelled rows instead of one wall of pills: what the Copilot may
           use, then how hard it thinks. Shortcuts live in the tooltips — printed
           on every pill they doubled the width and made the panel unreadable. -->
      <div v-if="prefs.controlsOpen" class="controls-panel">
        <div class="controls-grid">
          <span class="controls-row-label">{{ $t('copilot.controls.tools') }}</span>
          <div class="flex min-w-0 flex-wrap items-center gap-1">
            <UTooltip
              v-for="b in toolToggles"
              :key="b.key"
              :text="`${b.label} — ${b.hint}`"
              :kbds="b.kbds"
            >
              <button
                type="button"
                class="composer-toggle"
                :class="{ 'composer-toggle-on': b.on }"
                :disabled="b.key === 'tradingEnabled' && !prefs.connectorsEnabled"
                :aria-pressed="b.on"
                :aria-label="b.label"
                @click="toggle(b.key)"
              >
                <UIcon :name="b.icon" class="size-3" />
                <span class="composer-toggle-label">{{ b.label }}</span>
              </button>
            </UTooltip>
          </div>

          <span class="controls-row-label">{{ $t('copilot.controls.reasoning') }}</span>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <div class="reasoning-seg" role="radiogroup" :aria-label="$t('copilot.controls.reasoning')">
              <UTooltip
                v-for="level in reasoningLevels"
                :key="level.value"
                :text="level.hint"
                :kbds="level.kbds"
              >
                <button
                  type="button"
                  role="radio"
                  class="reasoning-seg-item"
                  :class="{ 'reasoning-seg-item-on': prefs.reasoningLevel === level.value }"
                  :aria-checked="prefs.reasoningLevel === level.value"
                  :aria-label="level.label"
                  @click="setReasoning(level.value)"
                >
                  {{ level.label }}
                </button>
              </UTooltip>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* Tool pills: outlined when off, a quiet primary tint when on. */
.composer-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  background: transparent;
  padding: 0.2rem 0.55rem;
  font-size: 11px;
  font-weight: 500;
  color: var(--ui-text-muted);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}

.composer-toggle:hover {
  color: var(--ui-text-highlighted);
  border-color: var(--ui-border-accented);
}

.composer-toggle-on {
  border-color: color-mix(in oklch, var(--ui-primary) 35%, transparent);
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  color: var(--ui-primary);
}

.composer-toggle-on:hover {
  color: var(--ui-primary);
  border-color: color-mix(in oklch, var(--ui-primary) 55%, transparent);
}

/* Label above its row: a side column of labels ate a third of a narrow panel
   and pushed the pills onto three lines. */
.controls-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  row-gap: 0.3rem;
  padding: 0.5rem 0.25rem 0.1rem;
}

.controls-grid > .controls-row-label:not(:first-child) {
  margin-top: 0.35rem;
}

.controls-row-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ui-text-dimmed);
}

.reasoning-seg {
  display: inline-flex;
  gap: 2px;
  border-radius: 9999px;
  padding: 2px;
  background: var(--ui-bg-elevated);
}

.reasoning-seg-item {
  border-radius: 9999px;
  padding: 0.15rem 0.65rem;
  font-size: 11px;
  font-weight: 500;
  color: var(--ui-text-muted);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, box-shadow 0.15s;
}

.reasoning-seg-item:hover {
  color: var(--ui-text-highlighted);
}

.reasoning-seg-item-on {
  background: var(--ui-bg);
  color: var(--ui-text-highlighted);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.08), 0 0 0 1px var(--ui-border);
}

.crt-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 9999px;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
}

.crt-toggle:hover {
  color: var(--ui-text-highlighted);
  background: var(--ui-bg-elevated);
}

.crt-toggle-on {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
}

.controls-bar {
  display: flex;
  justify-content: space-between;
  width: 100%;
  align-items: center;
  gap: 0.35rem;
  padding: 0.15rem 0.25rem;
  font-size: 10.5px;
  font-weight: 550;
  color: var(--ui-text-dimmed);
}

/* The disclosure itself. It used to be the whole bar, which is why the meter could not
   have a button next to it — nothing clickable nests inside a <button>. */
.controls-bar-start {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
  border: none;
  border-radius: 0.375rem;
  background: transparent;
  padding: 0.1rem 0.25rem;
  font: inherit;
  color: inherit;
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
}

.controls-bar-clock {
  margin-inline-end: 0.25rem;
  font-size: 10px;
  letter-spacing: 0.02em;
  color: var(--ui-text-muted);
  pointer-events: none;
  user-select: none;
}

.controls-bar-end {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}

/* The fold, sized to sit level with the meter beside it. */
.context-compact {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  background: transparent;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.context-compact:hover:not(:disabled) {
  color: var(--ui-text-highlighted);
  border-color: var(--ui-border-accented);
  background: color-mix(in oklch, var(--ui-bg-elevated) 65%, transparent);
}

.context-compact:disabled {
  opacity: 0.45;
  cursor: default;
}

.context-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 9999px;
  color: var(--ui-text-muted);
  flex-shrink: 0;
}

.context-badge-ring {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.context-badge-track {
  stroke: color-mix(in oklch, var(--ui-text-dimmed) 35%, transparent);
}

.context-badge-fill {
  stroke: var(--ui-primary);
  transition: stroke-dasharray 240ms ease, stroke 240ms ease;
}

/* The ring is the only notice that Compact has appeared, or that the next send will
   fold the thread by itself. */
.context-badge.is-warning .context-badge-fill {
  stroke: var(--ui-warning);
}

.context-badge.is-critical .context-badge-fill {
  stroke: var(--ui-error);
}

.context-badge-level {
  position: relative;
  z-index: 1;
  font-size: 7.5px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
  color: var(--ui-text-highlighted);
}

.controls-bar-start:hover {
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 65%, transparent);
}

.controls-chevron {
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.controls-chevron-open {
  transform: rotate(180deg);
}

.controls-panel {
  overflow: hidden;
}

.controls-panel-enter-active,
.controls-panel-leave-active {
  transition:
    height 240ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 180ms ease;
}

.composer-toggle:disabled {
  opacity: 0.45;
  cursor: default;
}

@media (prefers-reduced-motion: reduce) {
  .controls-chevron,
  .controls-panel-enter-active,
  .controls-panel-leave-active {
    transition: none;
  }
}
</style>
