<script setup lang="ts">
// Act 1 — the interview. A CRT terminal where NEXO types its questions a
// character at a time and the user answers; every answer is applied to real app
// state the moment it lands, so the chrome repaints mid-conversation (the accent
// especially — the terminal itself is themed by it, so the room changes color
// around the robot while it's still talking).
//
// The transcript is plain strings, deliberately: once a line is printed it keeps
// the language it was printed in, so switching locale mid-interview reads like
// the robot changing languages rather than the history rewriting itself.

import {
  COLOR_CHOICES,
  COUNTRIES_LIMIT,
  SPOKEN_LANGUAGES,
  parseColorInput
} from '~/onboarding/script'
import { prefersReducedMotion, typeInto } from '~/onboarding/typewriter'
import { COUNTRIES, countryFlagEmoji } from '~/utils/profile/country'

const emit = defineEmits<{ tour: [], done: [] }>()

const { t, locale, locales } = useI18n({ useScope: 'global' })
const { answers, setAnswer } = useOnboarding()
const { applyName, applyColor, applyCountry, applyLocale } = useOnboardingApply()

const reduced = prefersReducedMotion()

// ---- transcript ----------------------------------------------------------

// `text` is the animated copy (decorative). `full` is the whole line, known up
// front — screen readers read that and never wait on the typewriter.
interface Line { id: number, who: 'bot' | 'user' | 'boot', text: string, full: string }

const lines = ref<Line[]>([])
const scrollEl = ref<HTMLElement | null>(null)
let seq = 0

/** Set when the component unmounts, so an in-flight type loop bails out. */
let disposed = false
/** Set by a click on the transcript: finish the current line instantly. */
const rushing = ref(false)

const typing = ref(false)

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

// Coalesced to one scroll per frame: the typewriter calls this on EVERY character,
// and reading scrollHeight each time forces a synchronous layout — enough thrash to
// drag the typing cadence to a crawl (measured ~90ms/char before this).
let scrollQueued = false
function scrollToEnd() {
  if (scrollQueued || !import.meta.client) return
  scrollQueued = true
  requestAnimationFrame(() => {
    scrollQueued = false
    const el = scrollEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

/** Print a line the robot "speaks". Boot chatter scrolls faster than speech. */
async function type(text: string, who: 'bot' | 'boot' = 'bot') {
  const line = reactive<Line>({ id: ++seq, who, text: '', full: text })
  lines.value.push(line)
  typing.value = true

  await typeInto(text, (partial) => {
    line.text = partial
    scrollToEnd()
  }, {
    speed: reduced ? 0 : (who === 'boot' ? 9 : 19),
    rushed: () => rushing.value,
    disposed: () => disposed
  })

  if (disposed) return
  typing.value = false
  scrollToEnd()
}

function say(text: string, who: Line['who'] = 'user') {
  lines.value.push({ id: ++seq, who, text, full: text })
  scrollToEnd()
}

/** A pause where the robot visibly thinks. */
async function beat(ms = 420) {
  thinking.value = true
  await sleep(reduced ? 0 : ms)
  thinking.value = false
}

// ---- flow ----------------------------------------------------------------

type Step = 'boot' | 'name' | 'color' | 'country' | 'language' | 'spoken' | 'outro'

const step = ref<Step>('boot')
const thinking = ref(false)
const celebrating = ref(false)

// Declared before the computeds below, which read it to decide whether the robot
// is listening.
const input = ref('')
const inputEl = ref<HTMLInputElement | null>(null)

const robotState = computed(() => {
  if (celebrating.value) return 'happy'
  if (typing.value) return 'talking'
  if (thinking.value) return 'thinking'
  // The robot visibly reads along as you type — ears light, head cocks toward you.
  if (input.value.trim()) return 'listening'
  return 'idle'
})

/** A word for what the robot is doing right now, under its nameplate. The states
 *  are legible from the animation alone, but naming them makes NEXO read as a
 *  thing with a status rather than a decoration that happens to move. */
const robotStatus = computed(() => {
  if (step.value === 'boot') return 'booting'
  if (celebrating.value) return 'done'
  if (typing.value) return 'talking'
  if (thinking.value) return 'thinking'
  if (input.value.trim()) return 'listening'
  return 'ready'
})

/** The accent the robot and terminal wear — live, so picking a color repaints
 *  this panel immediately (before the theme write even settles). */
const accent = computed(() => answers.value.color)

function focusInput() {
  nextTick(() => inputEl.value?.focus())
}

/** True while the robot holds the mic — the composer is disabled. */
const busy = computed(() => typing.value || thinking.value)

/** What the live region announces: the newest line the ROBOT spoke, in full. The
 *  user's own echoed answers are skipped — they already know what they typed, and
 *  re-announcing them would double every turn. */
const lastSpoken = computed(() => {
  for (let i = lines.value.length - 1; i >= 0; i--) {
    const line = lines.value[i]!
    if (line.who !== 'user') return line.full
  }
  return ''
})

async function runBoot() {
  await type(t('account.onboarding.terminal.boot1'), 'boot')
  await type(t('account.onboarding.terminal.boot2'), 'boot')
  await type(t('account.onboarding.terminal.boot3'), 'boot')
  await beat(300)
  await type(t('account.onboarding.terminal.greet'))
  await type(t('account.onboarding.terminal.qName'))
  step.value = 'name'
  focusInput()
}

async function submitName(raw: string) {
  const name = raw.trim().slice(0, 60)
  if (!name) return
  say(name)
  input.value = ''
  setAnswer('name', name)
  await beat()
  void applyName(name)
  await type(t('account.onboarding.terminal.replyName', { name }))
  await type(t('account.onboarding.terminal.qColor'))
  step.value = 'color'
  focusInput()
}

const colorAliases = computed(() => {
  const map: Record<string, string> = {}
  for (const c of COLOR_CHOICES) {
    map[t(`account.onboarding.colors.${c.id}`).toLowerCase()] = c.hex
  }
  return map
})

/** `echo` is what the transcript shows: a tapped swatch echoes its name, typed
 *  input echoes verbatim (so a typo is visible in the history that follows it). */
async function submitColor(raw: string, echo = raw) {
  const hex = parseColorInput(raw, colorAliases.value)
  if (!hex) {
    say(echo)
    input.value = ''
    await beat(260)
    await type(t('account.onboarding.terminal.colorUnknown'))
    focusInput()
    return
  }
  say(echo)
  input.value = ''
  setAnswer('color', hex)
  await beat()
  // Repaint first, then talk about it — the line lands on an already-new accent.
  void applyColor(hex)
  await type(t('account.onboarding.terminal.replyColor'))
  await type(t('account.onboarding.terminal.qCountry'))
  step.value = 'country'
  focusInput()
}

const countryMatches = computed(() => {
  const q = input.value.trim().toLowerCase()
  if (step.value !== 'country' || !q) return []
  const starts: typeof COUNTRIES = []
  const contains: typeof COUNTRIES = []
  for (const entry of COUNTRIES) {
    const name = entry[1].toLowerCase()
    if (name.startsWith(q) || entry[0].toLowerCase() === q) starts.push(entry)
    else if (name.includes(q)) contains.push(entry)
  }
  return [...starts, ...contains].slice(0, COUNTRIES_LIMIT)
})

async function submitCountry(code: string | null, label: string) {
  say(label)
  input.value = ''
  setAnswer('countryCode', code)
  await beat()
  void applyCountry(code)
  await type(
    code
      ? t('account.onboarding.terminal.replyCountry', {
          flag: countryFlagEmoji(code),
          country: label
        })
      : t('account.onboarding.terminal.replyCountrySkipped')
  )
  await type(t('account.onboarding.terminal.qLanguage'))
  step.value = 'language'
}

/** The app's built locales, offered as chips. */
const localeChips = computed(() =>
  (locales.value as { code: string, name?: string }[]).map(l => ({
    code: l.code,
    label: l.name ?? l.code
  }))
)

async function submitLanguage(code: string, label: string) {
  say(label)
  setAnswer('locale', code)
  await beat()
  // Switch BEFORE speaking: the reply arrives in the language just chosen.
  await applyLocale(code)
  await type(t('account.onboarding.terminal.replyLanguage'))
  await type(t('account.onboarding.terminal.qSpoken'))
  step.value = 'spoken'
}

const spokenPicks = ref<string[]>([])

const spokenChips = computed(() =>
  SPOKEN_LANGUAGES.map(code => ({
    code,
    label: t(`account.onboarding.langNames.${code}`)
  }))
)

function toggleSpoken(code: string) {
  spokenPicks.value = spokenPicks.value.includes(code)
    ? spokenPicks.value.filter(c => c !== code)
    : [...spokenPicks.value, code]
}

async function submitSpoken() {
  const picks = spokenPicks.value
  setAnswer('spoken', picks)
  say(
    picks.length
      ? picks.map(c => t(`account.onboarding.langNames.${c}`)).join(', ')
      : t('account.onboarding.terminal.noneSpoken')
  )
  await beat()
  await type(
    picks.length
      ? t('account.onboarding.terminal.replySpoken', { n: picks.length })
      : t('account.onboarding.terminal.replySpokenNone')
  )
  celebrating.value = true
  await type(t('account.onboarding.terminal.outro', {
    name: answers.value.name || t('account.onboarding.terminal.friend')
  }))
  step.value = 'outro'
}

/** Enter in the composer routes to whichever question is live. */
function onSubmit() {
  if (busy.value) return
  const raw = input.value
  if (step.value === 'name') return void submitName(raw)
  if (step.value === 'color') return void submitColor(raw)
  if (step.value === 'country') {
    const top = countryMatches.value[0]
    if (top) return void submitCountry(top[0], top[1])
  }
}

/** Click anywhere in the transcript to fast-forward the line being typed. */
function rush() {
  if (!typing.value) return
  rushing.value = true
  nextTick(() => { rushing.value = false })
}

const showComposer = computed(() =>
  step.value === 'name' || step.value === 'color' || step.value === 'country'
)

const placeholder = computed(() => {
  if (step.value === 'name') return t('account.onboarding.terminal.phName')
  if (step.value === 'color') return t('account.onboarding.terminal.phColor')
  if (step.value === 'country') return t('account.onboarding.terminal.phCountry')
  return ''
})

// Keep focus on whatever the user is meant to answer with. Chip steps have no
// composer, so focus the first chip — and only once the robot has stopped talking,
// since the chips are disabled (and therefore unfocusable) while it types.
watch([step, busy], ([s, isBusy]) => {
  if (isBusy) return
  if (s === 'name' || s === 'color' || s === 'country') {
    focusInput()
    return
  }
  nextTick(() => {
    const first = scrollEl.value?.querySelector<HTMLButtonElement>(
      '.term-chips button:not(:disabled), .term-cta button:not(:disabled)'
    )
    first?.focus({ preventScroll: true })
  })
})

/** Esc bails out of the interview, matching the tour and every modal in the app. */
function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  emit('done')
}

onMounted(() => {
  void runBoot()
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div class="term-wrap" :style="accent ? { '--a': accent } : undefined">
    <!-- The robot sits beside the tube, reacting to whatever it's doing. -->
    <div class="term-bot">
      <AccountOnboardingRobot :state="robotState" :accent="accent" :size="150" />
      <p class="term-bot-name">NEXO<span class="term-bot-ver">v1.0</span></p>
      <!-- What it's doing, in a word. The animation already says it; naming it
           makes NEXO read as a thing with a state rather than moving decoration. -->
      <p class="term-bot-status">
        <span class="term-bot-dot" :class="`is-${robotStatus}`" aria-hidden="true" />
        {{ t(`account.onboarding.terminal.status.${robotStatus}`) }}
      </p>
    </div>

    <section
      class="term"
      role="dialog"
      aria-modal="true"
      :aria-label="t('account.onboarding.terminal.title')"
      :aria-busy="busy"
    >
      <header class="term-bar">
        <span class="term-dot" /><span class="term-dot" /><span class="term-dot" />
        <span class="term-title">{{ t('account.onboarding.terminal.title') }}</span>
        <button type="button" class="term-skip" @click="emit('done')">
          {{ t('account.onboarding.skip') }}
        </button>
      </header>

      <div ref="scrollEl" class="term-screen" @click="rush">
        <!-- The visible transcript animates, so it's decoration; the live region
             below carries the same content in full for assistive tech. -->
        <p
          v-for="line in lines"
          :key="line.id"
          class="term-line"
          :class="`term-line--${line.who}`"
          aria-hidden="true"
        >
          <span class="term-gutter">{{ line.who === 'user' ? '$' : '>' }}</span>
          <span class="term-text">{{ line.text }}</span>
        </p>
        <p class="sr-only" aria-live="polite">{{ lastSpoken }}</p>

        <!-- Chip answers live inside the screen, under the live question. -->
        <div v-if="step === 'color'" class="term-chips">
          <UTooltip
            v-for="c in COLOR_CHOICES"
            :key="c.id"
            :text="t(`account.onboarding.colors.${c.id}`)"
          >
            <button
              type="button"
              class="swatch"
              :style="{ '--s': c.hex }"
              :disabled="busy"
              @click="submitColor(c.hex, t(`account.onboarding.colors.${c.id}`))"
            >
              <span class="swatch-dot" />
              <span>{{ t(`account.onboarding.colors.${c.id}`) }}</span>
            </button>
          </UTooltip>
        </div>

        <div v-else-if="step === 'country'" class="term-chips">
          <button
            v-for="[code, name] in countryMatches"
            :key="code"
            type="button"
            class="chip"
            :disabled="busy"
            @click="submitCountry(code, name)"
          >
            {{ countryFlagEmoji(code) }} {{ name }}
          </button>
          <button type="button" class="chip chip--ghost" :disabled="busy" @click="submitCountry(null, t('account.onboarding.terminal.skipCountry'))">
            {{ t('account.onboarding.terminal.skipCountry') }}
          </button>
        </div>

        <div v-else-if="step === 'language'" class="term-chips">
          <button
            v-for="l in localeChips"
            :key="l.code"
            type="button"
            class="chip"
            :class="locale === l.code ? 'chip--on' : ''"
            :disabled="busy"
            @click="submitLanguage(l.code, l.label)"
          >
            {{ l.label }}
          </button>
        </div>

        <div v-else-if="step === 'spoken'" class="term-chips">
          <button
            v-for="l in spokenChips"
            :key="l.code"
            type="button"
            class="chip"
            :class="spokenPicks.includes(l.code) ? 'chip--on' : ''"
            :disabled="busy"
            @click="toggleSpoken(l.code)"
          >
            {{ l.label }}
          </button>
          <button type="button" class="chip chip--go" :disabled="busy" @click="submitSpoken">
            {{ spokenPicks.length ? t('account.onboarding.terminal.spokenDone') : t('account.onboarding.terminal.noneSpoken') }}
          </button>
        </div>

        <div v-else-if="step === 'outro'" class="term-cta">
          <UButton
            color="primary"
            size="lg"
            class="rounded-xl font-medium"
            trailing-icon="i-lucide-arrow-right"
            :disabled="busy"
            @click="emit('tour')"
          >
            {{ t('account.onboarding.terminal.tourCta') }}
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="lg"
            class="rounded-xl"
            :disabled="busy"
            @click="emit('done')"
          >
            {{ t('account.onboarding.terminal.exploreCta') }}
          </UButton>
        </div>

        <span v-if="typing" class="term-caret" aria-hidden="true" />
      </div>

      <form v-if="showComposer" class="term-composer" @submit.prevent="onSubmit">
        <span class="term-prompt" aria-hidden="true">$</span>
        <input
          ref="inputEl"
          v-model="input"
          class="term-input"
          type="text"
          :placeholder="placeholder"
          :disabled="busy"
          :aria-label="placeholder"
          autocomplete="off"
          spellcheck="false"
        >
        <UButton
          type="submit"
          color="primary"
          variant="ghost"
          size="xs"
          icon="i-lucide-corner-down-left"
          :disabled="busy || !input.trim()"
          :aria-label="t('account.onboarding.terminal.send')"
        />
      </form>
    </section>
  </div>
</template>

<style scoped>
.term-wrap {
  --a: var(--ui-primary);

  display: flex;
  align-items: flex-end;
  gap: clamp(4px, 2vw, 22px);
  width: min(100vw - 2rem, 46rem);
}

.term-bot {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 0 0 auto;
  padding-bottom: 8px;
}

.term-bot-name {
  display: flex;
  align-items: baseline;
  gap: 4px;
  margin-top: -6px;
  font-family: var(--nexow-font-mono, ui-monospace, monospace);
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.14em;
  color: var(--a);
}
.term-bot-ver {
  font-size: 0.55rem;
  font-weight: 400;
  opacity: 0.55;
}

.term-bot-status {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
  font-family: var(--nexow-font-mono, ui-monospace, monospace);
  font-size: 0.58rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ui-text-dimmed);
}

.term-bot-dot {
  width: 5px;
  height: 5px;
  border-radius: 9999px;
  background: var(--a);
  box-shadow: 0 0 6px var(--a);
}
/* Idle states sit still; the working ones pulse, so the readout carries the same
   information as the robot even at a glance. */
.term-bot-dot.is-talking,
.term-bot-dot.is-thinking,
.term-bot-dot.is-booting { animation: term-blink 1s steps(1) infinite; }
.term-bot-dot.is-ready { opacity: 0.45; box-shadow: none; }

/* ── the tube ───────────────────────────────────────────────────────────── */
.term {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid color-mix(in oklch, var(--a) 34%, transparent);
  border-radius: 16px;
  background: color-mix(in oklch, var(--ui-bg) 82%, #05070d);
  box-shadow:
    0 30px 70px -30px rgb(0 0 0 / 70%),
    0 0 0 1px color-mix(in oklch, var(--a) 10%, transparent),
    inset 0 0 90px -30px color-mix(in oklch, var(--a) 40%, transparent);
  animation: term-in 0.45s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}

.term-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid color-mix(in oklch, var(--a) 22%, transparent);
  background: color-mix(in oklch, var(--a) 8%, transparent);
}

.term-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: color-mix(in oklch, var(--a) 45%, transparent);
}

.term-title {
  flex: 1;
  padding-left: 6px;
  font-family: var(--nexow-font-mono, ui-monospace, monospace);
  font-size: 0.66rem;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: color-mix(in oklch, var(--a) 80%, var(--ui-text-muted));
}

.term-skip {
  border: none;
  background: transparent;
  font-size: 0.68rem;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.2s;
}
.term-skip:hover { color: var(--ui-text-highlighted); }
.term-skip:focus-visible { outline: 2px solid var(--a); outline-offset: 2px; }

.term-screen {
  position: relative;
  min-height: clamp(13rem, 42vh, 20rem);
  max-height: 52vh;
  overflow-y: auto;
  padding: 14px 16px 16px;
  font-family: var(--nexow-font-mono, ui-monospace, monospace);
  font-size: 0.82rem;
  line-height: 1.65;
  cursor: text;
}

/* Phosphor grille over the whole screen. */
.term-screen::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: repeating-linear-gradient(
    to bottom,
    color-mix(in oklch, var(--ui-text) 5%, transparent) 0 1px,
    transparent 1px 3px
  );
  opacity: 0.4;
  mix-blend-mode: overlay;
}

.term-line {
  display: flex;
  gap: 8px;
  text-wrap: pretty;
}

.term-gutter {
  flex: 0 0 auto;
  user-select: none;
  opacity: 0.5;
}

.term-line--bot .term-text {
  color: color-mix(in oklch, var(--a) 55%, var(--ui-text-highlighted));
  text-shadow: 0 0 8px color-mix(in oklch, var(--a) 22%, transparent);
}
.term-line--bot .term-gutter { color: var(--a); }

.term-line--user .term-text { color: var(--ui-text-highlighted); font-weight: 600; }
.term-line--user .term-gutter { color: var(--ui-text-dimmed); }

.term-line--boot .term-text,
.term-line--boot .term-gutter {
  color: var(--ui-text-dimmed);
  font-size: 0.74rem;
}

.term-caret {
  display: inline-block;
  width: 8px;
  height: 1em;
  translate: 0 2px;
  background: var(--a);
  animation: term-blink 1s steps(1) infinite;
}

/* ── answer chips ───────────────────────────────────────────────────────── */
.term-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 10px;
}

.chip,
.swatch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 11px;
  border: 1px solid color-mix(in oklch, var(--a) 30%, transparent);
  border-radius: 9999px;
  background: color-mix(in oklch, var(--a) 7%, transparent);
  font-family: inherit;
  font-size: 0.74rem;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  transition: background 0.16s, border-color 0.16s, transform 0.16s;
}

.chip:hover:not(:disabled),
.swatch:hover:not(:disabled) {
  background: color-mix(in oklch, var(--a) 18%, transparent);
  transform: translateY(-1px);
}
.chip:disabled,
.swatch:disabled { opacity: 0.45; cursor: default; }
.chip:focus-visible,
.swatch:focus-visible { outline: 2px solid var(--a); outline-offset: 2px; }

.chip--on {
  border-color: var(--a);
  background: color-mix(in oklch, var(--a) 26%, transparent);
}
.chip--ghost { border-style: dashed; opacity: 0.8; }
.chip--go {
  border-color: var(--a);
  background: color-mix(in oklch, var(--a) 22%, transparent);
  font-weight: 600;
}

.swatch-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--s);
  box-shadow: 0 0 8px var(--s);
}

.term-cta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 14px;
}

/* ── composer ───────────────────────────────────────────────────────────── */
.term-composer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-top: 1px solid color-mix(in oklch, var(--a) 22%, transparent);
  background: color-mix(in oklch, var(--a) 5%, transparent);
}

.term-prompt {
  font-family: var(--nexow-font-mono, ui-monospace, monospace);
  font-size: 0.85rem;
  color: var(--a);
}

.term-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  font-family: var(--nexow-font-mono, ui-monospace, monospace);
  font-size: 0.85rem;
  color: var(--ui-text-highlighted);
  outline: none;
}
.term-input::placeholder { color: var(--ui-text-dimmed); }

@keyframes term-in {
  from { opacity: 0; transform: translateY(14px) scale(0.985); }
  to { opacity: 1; transform: none; }
}

@keyframes term-blink {
  0%, 50% { opacity: 1; }
  50.01%, 100% { opacity: 0; }
}

/* Narrow: the robot steps aside and shrinks so the tube keeps the width. */
@media (max-width: 640px) {
  .term-wrap { flex-direction: column; align-items: stretch; gap: 0; }
  .term-bot { flex-direction: row; align-items: center; gap: 8px; padding-bottom: 4px; }
  .term-bot :deep(svg) { width: 84px; }
  .term-bot-name { margin-top: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .term { animation: none; }
  .term-caret { animation: none; opacity: 1; }
  .chip:hover:not(:disabled),
  .swatch:hover:not(:disabled) { transform: none; }
}
</style>
