<script setup lang="ts">
// The boot failure surface. Cloud hydration dies here — usually because the
// network never came back — and the old screen was a cloud icon, a raw
// "cloud hydration failed", and a stock button. This one is the whole viewport:
// drifting aurora, a slow signal orrery, and a retry that still calls the
// auth plugin's boot retry.
//
// Motion is transform / opacity / dash only, and it stops under
// prefers-reduced-motion. The illustration is decoration; the title carries
// the meaning.

const { t } = useI18n({ useScope: 'global' })
const { bootError, retryBoot } = useAppBoot()

const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
const gradId = `boot-grad-${uid}`
const washId = `boot-wash-${uid}`
const glowId = `boot-glow-${uid}`

const CX = 200
const CY = 200

function polar(deg: number, r: number) {
  const a = (deg * Math.PI) / 180
  return {
    x: +(CX + Math.cos(a) * r).toFixed(2),
    y: +(CY + Math.sin(a) * r).toFixed(2)
  }
}

const nodes = [
  { deg: -90, lost: false },
  { deg: 30, lost: true },
  { deg: 150, lost: false }
].map((n) => ({
  ...n,
  at: polar(n.deg, 128),
  from: polar(n.deg, 46),
  to: polar(n.deg, n.lost ? 84 : 114),
  stubFrom: polar(n.deg, 108),
  stubTo: polar(n.deg, 120)
}))

const ticks = Array.from({ length: 36 }, (_, i) => {
  const major = i % 3 === 0
  const a0 = polar(-90 + i * 10, major ? 172 : 178)
  const a1 = polar(-90 + i * 10, 188)
  return { major, x1: a0.x, y1: a0.y, x2: a1.x, y2: a1.y }
})

const sparks = [
  { ...polar(-18, 168), d: '0s' },
  { ...polar(58, 154), d: '1.1s' },
  { ...polar(118, 176), d: '0.4s' },
  { ...polar(198, 160), d: '1.7s' },
  { ...polar(248, 184), d: '0.8s' },
  { ...polar(312, 150), d: '1.4s' }
]

// Internal slugs ("cloud hydration failed") stay in the console. A sentence
// written for a person — the storage-settings failure, for one — replaces
// the generic line.
const subtitle = computed(() => {
  const raw = bootError.value?.trim() ?? ''
  if (raw.length >= 48 && /^[\p{Lu}]/u.test(raw)) return raw
  return t('account.boot.errorSubtitle')
})

function onRetry() {
  retryBoot()
}
</script>

<template>
  <section
    class="boot-stage"
    role="alert"
    :aria-label="t('account.boot.errorTitle')"
  >
    <div class="boot-mesh" aria-hidden="true">
      <span class="boot-blob boot-blob--a" />
      <span class="boot-blob boot-blob--b" />
      <span class="boot-blob boot-blob--c" />
      <span class="boot-blob boot-blob--d" />
    </div>
    <div class="boot-grid" aria-hidden="true" />
    <div class="boot-grain" aria-hidden="true" />
    <div class="boot-vignette" aria-hidden="true" />

    <div class="boot-content">
      <div class="boot-hero">
        <div class="boot-halo" aria-hidden="true" />
        <div class="boot-halo boot-halo--shift" aria-hidden="true" />

        <svg class="boot-art" viewBox="0 0 400 400" fill="none" aria-hidden="true">
          <defs>
            <linearGradient :id="gradId" x1="40" y1="28" x2="360" y2="372" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="var(--ui-primary)" />
              <stop offset="46%" stop-color="#5eead4" />
              <stop offset="100%" stop-color="#a5b4fc" />
            </linearGradient>
            <radialGradient :id="washId" cx="50%" cy="46%" r="52%">
              <stop offset="0%" stop-color="var(--ui-primary)" stop-opacity="0.34" />
              <stop offset="48%" stop-color="#818cf8" stop-opacity="0.1" />
              <stop offset="100%" stop-color="#818cf8" stop-opacity="0" />
            </radialGradient>
            <filter :id="glowId" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="2.4" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <circle cx="200" cy="200" r="156" :fill="`url(#${washId})`" />

          <g class="boot-spin boot-spin--slow">
            <line
              v-for="(tick, i) in ticks"
              :key="i"
              :x1="tick.x1"
              :y1="tick.y1"
              :x2="tick.x2"
              :y2="tick.y2"
              :stroke="`url(#${gradId})`"
              :stroke-width="tick.major ? 1.6 : 1"
              stroke-linecap="round"
              :stroke-opacity="tick.major ? 0.8 : 0.35"
            />
          </g>

          <g class="boot-spin boot-spin--tilt">
            <ellipse
              cx="200"
              cy="200"
              rx="168"
              ry="58"
              :stroke="`url(#${gradId})`"
              stroke-width="1.1"
              stroke-opacity="0.45"
            />
          </g>

          <g class="boot-spin boot-spin--seek" :filter="`url(#${glowId})`">
            <circle
              cx="200"
              cy="200"
              r="146"
              :stroke="`url(#${gradId})`"
              stroke-width="2.6"
              stroke-linecap="round"
              stroke-dasharray="92 826"
            />
            <circle cx="346" cy="200" r="3.4" fill="#ecfeff" />
            <circle cx="346" cy="200" r="6.5" fill="#5eead4" fill-opacity="0.35" />
          </g>

          <g class="boot-spin boot-spin--rev">
            <circle
              cx="200"
              cy="200"
              r="104"
              :stroke="`url(#${gradId})`"
              stroke-width="1.15"
              stroke-dasharray="2 9"
              stroke-opacity="0.55"
            />
          </g>

          <g class="boot-spin boot-spin--sat">
            <circle cx="200" cy="58" r="3.2" fill="#5eead4" />
            <circle cx="200" cy="58" r="7" fill="#5eead4" fill-opacity="0.28" />
          </g>
          <g class="boot-spin boot-spin--sat2">
            <circle cx="200" cy="318" r="2.4" fill="#c4b5fd" />
          </g>

          <g
            v-for="n in nodes"
            :key="n.deg"
            :class="n.lost ? 'boot-link boot-link--lost' : 'boot-link'"
          >
            <line
              :x1="n.from.x"
              :y1="n.from.y"
              :x2="n.to.x"
              :y2="n.to.y"
              :stroke="n.lost ? '#fb7185' : `url(#${gradId})`"
              :stroke-width="n.lost ? 1.3 : 1.45"
              stroke-linecap="round"
              :stroke-dasharray="n.lost ? '3 6' : undefined"
              :stroke-opacity="n.lost ? 0.95 : 0.75"
            />
            <line
              v-if="n.lost"
              class="boot-stub"
              :x1="n.stubFrom.x"
              :y1="n.stubFrom.y"
              :x2="n.stubTo.x"
              :y2="n.stubTo.y"
              stroke="#fb7185"
              stroke-width="1.6"
              stroke-linecap="round"
            />
            <circle
              :cx="n.at.x"
              :cy="n.at.y"
              r="12"
              :fill="n.lost ? '#fb7185' : 'var(--ui-primary)'"
              fill-opacity="0.16"
            />
            <circle
              :cx="n.at.x"
              :cy="n.at.y"
              :r="n.lost ? 5.5 : 5"
              :fill="n.lost ? 'none' : `url(#${gradId})`"
              :stroke="n.lost ? '#fb7185' : 'none'"
              stroke-width="1.6"
            />
            <circle
              v-if="!n.lost"
              :cx="n.at.x"
              :cy="n.at.y"
              r="1.8"
              fill="white"
            />
          </g>

          <circle
            v-for="(s, i) in sparks"
            :key="i"
            class="boot-spark"
            :cx="s.x"
            :cy="s.y"
            r="1.5"
            fill="#e0f2fe"
            :style="{ animationDelay: s.d }"
          />
        </svg>

        <div class="boot-core">
          <span class="boot-core__ring" />
          <span class="boot-core__ring boot-core__ring--b" />
          <span class="boot-core__glass">
            <UiNexowMarkIcon size-class="size-12" />
          </span>
        </div>
      </div>

      <p class="boot-eyebrow">
        <span class="boot-live" aria-hidden="true"><span class="boot-live__ping" /></span>
        {{ t('account.boot.errorEyebrow') }}
      </p>
      <h1 class="boot-title">{{ t('account.boot.errorTitle') }}</h1>
      <p class="boot-subtitle">{{ subtitle }}</p>

      <button type="button" class="boot-retry" @click="onRetry">
        <svg class="boot-retry__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M20 12a8 8 0 1 1-2.2-5.5"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
          <path
            d="M20 4.5V9h-4.5"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        {{ t('account.boot.retry') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.boot-stage {
  position: fixed;
  inset: 0;
  z-index: 20;
  overflow: hidden;
  background: var(--ui-bg);
  color: var(--ui-text);
}

.boot-mesh,
.boot-grid,
.boot-grain,
.boot-vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.boot-blob {
  position: absolute;
  border-radius: 9999px;
  filter: blur(72px);
  will-change: transform;
}

.boot-blob--a {
  top: -18%;
  left: -12%;
  width: 54vw;
  height: 54vw;
  background: color-mix(in oklch, var(--ui-primary) 62%, transparent);
  animation: boot-drift-a 26s ease-in-out infinite alternate;
}

.boot-blob--b {
  right: -16%;
  bottom: -24%;
  width: 58vw;
  height: 58vw;
  background: color-mix(in oklch, #7c3aed 48%, transparent);
  animation: boot-drift-b 32s ease-in-out infinite alternate;
}

.boot-blob--c {
  top: 8%;
  right: 6%;
  width: 34vw;
  height: 34vw;
  background: color-mix(in oklch, #22d3ee 42%, transparent);
  animation: boot-drift-c 22s ease-in-out infinite alternate;
}

.boot-blob--d {
  bottom: 6%;
  left: 18%;
  width: 28vw;
  height: 28vw;
  background: color-mix(in oklch, #818cf8 36%, transparent);
  animation: boot-drift-a 30s ease-in-out infinite alternate-reverse;
}

/* On a light surface the same mixes read as paint, not glow. Pull them back
   so the aurora stays a wash and the type stays the loudest thing. */
:global(html:not(.dark)) .boot-blob--a {
  background: color-mix(in oklch, var(--ui-primary) 32%, transparent);
}
:global(html:not(.dark)) .boot-blob--b {
  background: color-mix(in oklch, #7c3aed 20%, transparent);
}
:global(html:not(.dark)) .boot-blob--c {
  background: color-mix(in oklch, #22d3ee 22%, transparent);
}
:global(html:not(.dark)) .boot-blob--d {
  background: color-mix(in oklch, #818cf8 16%, transparent);
}
:global(html:not(.dark)) .boot-halo { opacity: 0.42; }
:global(html:not(.dark)) .boot-grain { opacity: 0.07; }

.boot-grid {
  background-image: radial-gradient(
    color-mix(in oklch, var(--ui-text) 22%, transparent) 1px,
    transparent 1px
  );
  background-size: 22px 22px;
  mask-image: radial-gradient(ellipse 58% 48% at 50% 42%, #000 12%, transparent 72%);
  opacity: 0.55;
}

.boot-grain {
  opacity: 0.16;
  mix-blend-mode: overlay;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23n)'/%3E%3C/svg%3E");
  background-size: 140px 140px;
}

.boot-vignette {
  background:
    radial-gradient(ellipse 72% 58% at 50% 40%, transparent 0%, var(--ui-bg) 76%),
    linear-gradient(to top, var(--ui-bg) 0%, transparent 22%);
}

.boot-content {
  position: relative;
  z-index: 1;
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 1.5rem 1.5rem 2rem;
  text-align: center;
}

.boot-hero {
  position: relative;
  width: min(22.5rem, 86vw, 48vh);
  aspect-ratio: 1;
  margin-bottom: 0.25rem;
  flex: 0 1 auto;
}

.boot-halo {
  position: absolute;
  inset: 8%;
  border-radius: 9999px;
  background: conic-gradient(
    from 20deg,
    transparent 0deg,
    color-mix(in oklch, var(--ui-primary) 85%, white) 80deg,
    #5eead4 150deg,
    #a5b4fc 230deg,
    transparent 320deg
  );
  filter: blur(28px);
  opacity: 0.72;
  animation: boot-spin 18s linear infinite;
}

.boot-halo--shift {
  inset: 16%;
  opacity: 0.45;
  filter: blur(18px);
  animation-duration: 28s;
  animation-direction: reverse;
}

.boot-art {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.boot-spin {
  transform-box: view-box;
  transform-origin: center;
}

.boot-spin--slow { animation: boot-spin 54s linear infinite; }
.boot-spin--tilt { animation: boot-spin 40s linear infinite; }
.boot-spin--seek { animation: boot-spin 16s linear infinite; }
.boot-spin--rev { animation: boot-spin 36s linear infinite reverse; }
.boot-spin--sat { animation: boot-spin 20s linear infinite; }
.boot-spin--sat2 { animation: boot-spin 27s linear infinite reverse; }

.boot-link--lost {
  animation: boot-flicker 3.4s ease-in-out infinite;
}

.boot-stub {
  animation: boot-stub 2.4s ease-in-out infinite;
}

.boot-spark {
  animation: boot-twinkle 3.6s ease-in-out infinite;
}

.boot-core {
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 2;
  width: 4.75rem;
  height: 4.75rem;
  transform: translate(-50%, -50%);
}

.boot-core__ring {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  border: 1.5px solid color-mix(in oklch, var(--ui-primary) 65%, #5eead4);
  animation: boot-ping 3.8s ease-out infinite;
}

.boot-core__ring--b { animation-delay: 1.9s; }

.boot-core__glass {
  position: relative;
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, white 42%, var(--ui-primary));
  background:
    radial-gradient(circle at 50% 32%, rgb(255 255 255 / 0.22), transparent 58%),
    color-mix(in oklch, var(--ui-bg) 62%, transparent);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.35),
    0 0 0 6px color-mix(in oklch, var(--ui-primary) 12%, transparent),
    0 0 48px color-mix(in oklch, var(--ui-primary) 45%, transparent);
  backdrop-filter: blur(12px);
  animation: boot-breathe 5s ease-in-out infinite;
}

.boot-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: -0.5rem;
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.22em;
  text-transform: uppercase;
  color: color-mix(in oklch, var(--ui-text-muted, var(--ui-text)) 88%, var(--ui-primary));
}

.boot-live {
  position: relative;
  width: 0.45rem;
  height: 0.45rem;
  border-radius: 9999px;
  background: #fb7185;
  box-shadow: 0 0 10px #fb7185;
}

.boot-live__ping {
  position: absolute;
  inset: -0.28rem;
  border-radius: inherit;
  border: 1px solid #fb7185;
  animation: boot-live 2.2s ease-out infinite;
}

.boot-title {
  max-width: 11em;
  margin-top: 0.7rem;
  font-size: clamp(1.85rem, 4.6vw, 2.65rem);
  font-weight: 600;
  line-height: 1.02;
  letter-spacing: -0.035em;
  text-wrap: balance;
  color: var(--ui-text-highlighted, var(--ui-text));
}

.boot-subtitle {
  max-width: 26rem;
  margin-top: 0.7rem;
  font-size: 0.95rem;
  line-height: 1.55;
  color: var(--ui-text-muted, var(--ui-text));
}

.boot-retry {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  margin-top: 1.6rem;
  overflow: hidden;
  border: 0;
  border-radius: 9999px;
  padding: 0.78rem 1.35rem 0.78rem 1.15rem;
  font-size: 0.95rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: white;
  cursor: pointer;
  background-image: linear-gradient(
    105deg,
    color-mix(in oklch, var(--ui-primary) 72%, #042f2e) 0%,
    color-mix(in oklch, #14b8a6 78%, var(--ui-primary)) 46%,
    color-mix(in oklch, #6366f1 82%, var(--ui-primary)) 100%
  );
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.38),
    0 10px 36px -10px color-mix(in oklch, var(--ui-primary) 70%, transparent),
    0 0 48px -12px color-mix(in oklch, #818cf8 70%, transparent);
  transition: transform 0.18s ease, filter 0.18s ease;
}

.boot-retry::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 28%, rgb(255 255 255 / 0.38) 50%, transparent 72%);
  transform: translateX(-130%);
}

.boot-retry:hover {
  transform: translateY(-1px);
  filter: brightness(1.06);
}

.boot-retry:hover::after {
  animation: boot-sheen 0.75s ease;
}

.boot-retry:active {
  transform: translateY(0) scale(0.985);
}

.boot-retry:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 70%, white);
  outline-offset: 3px;
}

.boot-retry__icon {
  width: 1.05rem;
  height: 1.05rem;
}

@keyframes boot-spin {
  to { transform: rotate(360deg); }
}

@keyframes boot-drift-a {
  from { transform: translate3d(0, 0, 0) scale(1); }
  to { transform: translate3d(12%, 10%, 0) scale(1.16); }
}

@keyframes boot-drift-b {
  from { transform: translate3d(0, 0, 0) scale(1.08); }
  to { transform: translate3d(-14%, -8%, 0) scale(0.92); }
}

@keyframes boot-drift-c {
  from { transform: translate3d(0, 0, 0) scale(1); }
  to { transform: translate3d(-10%, 14%, 0) scale(1.12); }
}

@keyframes boot-ping {
  0% { transform: scale(0.7); opacity: 0.55; }
  100% { transform: scale(2.05); opacity: 0; }
}

@keyframes boot-breathe {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.045); }
}

@keyframes boot-flicker {
  0%, 100% { opacity: 0.45; }
  42% { opacity: 1; }
  48% { opacity: 0.35; }
  74% { opacity: 0.95; }
}

@keyframes boot-stub {
  0%, 100% { opacity: 0.15; }
  50% { opacity: 1; }
}

@keyframes boot-twinkle {
  0%, 100% { opacity: 0.15; }
  50% { opacity: 0.95; }
}

@keyframes boot-live {
  0% { transform: scale(0.6); opacity: 0.7; }
  100% { transform: scale(2.1); opacity: 0; }
}

@keyframes boot-sheen {
  to { transform: translateX(130%); }
}

@media (max-height: 720px) {
  .boot-content { padding-top: 1rem; padding-bottom: 1.25rem; }
  .boot-title { font-size: 1.7rem; }
  .boot-subtitle { margin-top: 0.45rem; }
  .boot-retry { margin-top: 1.15rem; }
}

@media (prefers-reduced-motion: reduce) {
  .boot-blob,
  .boot-halo,
  .boot-spin,
  .boot-link--lost,
  .boot-stub,
  .boot-spark,
  .boot-core__ring,
  .boot-core__glass,
  .boot-live__ping,
  .boot-retry,
  .boot-retry::after {
    animation: none;
  }

  .boot-link--lost,
  .boot-stub,
  .boot-spark,
  .boot-live__ping {
    opacity: 0.85;
  }
}
</style>
