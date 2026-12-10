<script setup lang="ts">
// Static, dismissible release highlights — a polished card pinned bottom-left.
// Highlights are parsed from CHANGELOG.md at build time; dismiss is per-version.
const { visible, highlights, dismiss, appVersion } = useReleaseBanner()
// Clear of the header when the theme puts it on the bottom edge.
const { headerBottom } = useChromeLayout()

// The banner's ambient loops — two drifting orbs under a 48px blur, the border orbit, the
// sheen, the icon's pulse — run only while someone is looking at it: a short intro when
// it appears, and whenever the pointer or focus is on it. Left running they were the
// largest single cost of a workspace at rest (measured: ~8% of the main thread, eleven
// animations repainting through the blur every frame) for a card in the corner.
const INTRO_MS = 6000
const intro = ref(false)
let introTimer: ReturnType<typeof setTimeout> | null = null
watch(visible, (on) => {
  if (introTimer) { clearTimeout(introTimer); introTimer = null }
  intro.value = !!on
  if (on) introTimer = setTimeout(() => { intro.value = false; introTimer = null }, INTRO_MS)
}, { immediate: true })
onBeforeUnmount(() => { if (introTimer) clearTimeout(introTimer) })

import { AI_BACKEND_ICON } from '~/widgets/apps/icons'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'

const SCOPE_ICONS: Record<string, string> = {
  account: 'i-lucide-user-circle',
  agents: AI_BACKEND_ICON,
  app: 'i-lucide-layout-dashboard',
  appearance: 'i-lucide-palette',
  backup: 'i-lucide-archive',
  bots: 'i-lucide-bot',
  build: 'i-lucide-wrench',
  community: COMMUNITY_ICON,
  connections: 'i-lucide-plug',
  copilot: 'i-lucide-sparkles',
  dashboard: 'i-lucide-grid-2x2',
  header: 'i-lucide-panel-top',
  library: 'i-lucide-boxes',
  settings: 'i-lucide-settings',
  sync: 'i-lucide-cloud',
  widgets: 'i-lucide-component'
}

function parseHighlight(line: string) {
  const sep = line.indexOf(' — ')
  if (sep === -1) return { scope: '', text: line }
  return {
    scope: line.slice(0, sep).trim(),
    text: line.slice(sep + 3).trim()
  }
}

function iconForScope(scope: string) {
  return SCOPE_ICONS[scope.toLowerCase()] ?? 'i-lucide-sparkles'
}

const parsed = computed(() =>
  highlights.value.map((line) => {
    const { scope, text } = parseHighlight(line)
    // Commit subjects start lower-case; on a card they read as sentences.
    return { scope, text: text.charAt(0).toUpperCase() + text.slice(1), icon: iconForScope(scope) }
  })
)
</script>

<template>
  <Teleport to="body">
    <Transition name="release-banner">
      <aside
        v-if="visible && parsed.length"
        role="status"
        aria-live="polite"
        class="release-banner pointer-events-auto fixed left-5 sm:left-16 z-[60] w-[min(calc(100vw-2.5rem),26rem)] sm:w-[min(calc(100vw-3rem),26rem)]"
        :class="headerBottom ? 'bottom-11' : 'bottom-5'"
        :data-intro="intro ? '' : undefined"
      >
        <div class="release-aurora" aria-hidden="true">
          <i class="orb orb-a" />
          <i class="orb orb-b" />
        </div>

        <div class="release-orbit-wrap">
          <div class="release-shell">
          <header class="release-head">
            <span class="release-icon">
              <UIcon name="i-lucide-rocket" class="size-5" />
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <p class="release-title">
                  {{ $t('release.title', { version: appVersion }) }}
                </p>
                <span class="release-version">v{{ appVersion }}</span>
              </div>
              <p class="release-sub">{{ $t('release.subtitle') }}</p>
            </div>
            <button
              type="button"
              class="release-close"
              :aria-label="$t('release.close')"
              @click="dismiss"
            >
              <UIcon name="i-lucide-x" class="size-4" />
            </button>
          </header>

          <ul class="release-list">
            <li
              v-for="(item, i) in parsed"
              :key="`${item.scope}-${i}`"
              class="release-item"
              :style="{ '--i': i }"
            >
              <span class="item-icon">
                <UIcon :name="item.icon" class="size-3.5" />
              </span>
              <div class="min-w-0 flex-1">
                <span v-if="item.scope" class="item-scope">{{ item.scope }}</span>
                <p class="item-text">{{ item.text }}</p>
              </div>
            </li>
          </ul>

          <footer class="release-foot">
            <NuxtLink to="/docs/changelog" class="release-link" @click="dismiss">
              <UIcon name="i-lucide-scroll-text" class="size-3.5" />
              {{ $t('release.changelog') }}
            </NuxtLink>
            <button type="button" class="release-cta" @click="dismiss">
              <UIcon name="i-lucide-thumbs-up" class="size-3.5" />
              {{ $t('release.close') }}
            </button>
          </footer>
          </div>
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* At rest the loops hold their pose (paused, never removed, so resuming is seamless);
   see `intro` in the script. */
.release-banner:not(:hover):not(:focus-within):not([data-intro]) .orb,
.release-banner:not(:hover):not(:focus-within):not([data-intro]) .release-orbit-wrap::before,
.release-banner:not(:hover):not(:focus-within):not([data-intro]) .release-shell::before,
.release-banner:not(:hover):not(:focus-within):not([data-intro]) .release-icon::after {
  animation-play-state: paused;
}

.release-banner {
  max-height: min(34rem, calc(100vh - 2rem - env(safe-area-inset-bottom)));
  max-height: min(34rem, calc(100dvh - 2rem - env(safe-area-inset-bottom)));
  filter: drop-shadow(0 28px 60px -28px color-mix(in oklch, var(--ui-primary) 70%, transparent));
}

.release-aurora {
  position: absolute;
  inset: -30% -10%;
  pointer-events: none;
  filter: blur(48px);
  opacity: 0.55;
}
.orb {
  position: absolute;
  display: block;
  border-radius: 50%;
  animation: release-drift 18s ease-in-out infinite;
}
.orb-a {
  width: 55%;
  height: 55%;
  left: -8%;
  top: 10%;
  background: radial-gradient(circle, color-mix(in oklch, var(--ui-primary) 70%, transparent), transparent 68%);
}
.orb-b {
  width: 45%;
  height: 45%;
  right: -6%;
  bottom: -8%;
  background: radial-gradient(circle, color-mix(in oklch, #a855f7 55%, transparent), transparent 68%);
  animation-delay: -7s;
}

/* 1px padding + oversized rotating conic gradient = smooth orbiting border. */
.release-orbit-wrap {
  position: relative;
  border-radius: 1.25rem;
  padding: 1px;
  overflow: hidden;
  isolation: isolate;
  max-height: inherit;
}
.release-orbit-wrap::before {
  content: '';
  position: absolute;
  inset: -120%;
  background: conic-gradient(
    from 0deg,
    color-mix(in oklch, var(--ui-primary) 95%, white),
    #c084fc,
    #a855f7,
    color-mix(in oklch, var(--ui-primary) 55%, transparent),
    color-mix(in oklch, var(--ui-border) 85%, transparent),
    color-mix(in oklch, var(--ui-primary) 95%, white)
  );
  animation: release-border-orbit 12s linear infinite;
  pointer-events: none;
  z-index: 0;
}

.release-shell {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  max-height: inherit;
  min-height: 0;
  overflow: hidden;
  border-radius: calc(1.25rem - 1px);
  background:
    radial-gradient(120% 90% at 0% 0%, color-mix(in oklch, var(--ui-primary) 14%, transparent), transparent 52%),
    radial-gradient(90% 70% at 100% 100%, color-mix(in oklch, #a855f7 10%, transparent), transparent 55%),
    color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, white 16%, transparent),
    0 16px 40px -24px rgb(0 0 0 / 0.45);
  backdrop-filter: blur(16px);
}

.release-shell::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    115deg,
    transparent 38%,
    color-mix(in oklch, white 14%, transparent) 50%,
    transparent 62%
  );
  transform: translateX(-120%);
  animation: release-sheen 5.5s ease-in-out infinite;
  pointer-events: none;
}

.release-head {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 1rem 1rem 0.75rem;
}

.release-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 2.75rem;
  height: 2.75rem;
  border-radius: 0.9rem;
  color: var(--ui-primary);
  background:
    linear-gradient(145deg, color-mix(in oklch, var(--ui-primary) 24%, transparent), color-mix(in oklch, var(--ui-primary) 8%, transparent));
  border: 1px solid color-mix(in oklch, var(--ui-primary) 36%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 20%, transparent);
  position: relative;
}

/* The glow pulses on a pseudo-element's opacity/transform (compositor-only). It used to animate
   the icon's own box-shadow, which repaints on the main thread every frame (test/perf: pausing
   it saved ~15% of an idle workspace's main-thread time). */
.release-icon::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  box-shadow: 0 0 28px -4px color-mix(in oklch, var(--ui-primary) 70%, transparent);
  animation: release-pulse 3.2s ease-in-out infinite;
}

.release-title {
  margin: 0;
  font-size: 0.9rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--ui-text-highlighted);
}

.release-version {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 0.12rem 0.45rem;
  font-size: 0.62rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 28%, transparent);
}

.release-sub {
  margin: 0.2rem 0 0;
  font-size: 0.68rem;
  line-height: 1.35;
  color: var(--ui-text-dimmed);
}

.release-close {
  flex: none;
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 0.55rem;
  border: 0;
  background: transparent;
  color: var(--ui-text-muted);
  cursor: pointer;
  outline: none;
  box-shadow: none;
  transition: color 0.2s, background-color 0.2s;
}
.release-close:hover {
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 75%, transparent);
}
.release-close:focus,
.release-close:focus-visible {
  outline: none;
  box-shadow: none;
}

.release-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  margin: 0;
  padding: 0 0.85rem 0.85rem;
  list-style: none;
  scrollbar-width: thin;
}

.release-item {
  display: flex;
  align-items: flex-start;
  gap: 0.65rem;
  padding: 0.55rem 0.65rem;
  border-radius: 0.85rem;
  border: 1px solid color-mix(in oklch, var(--ui-border) 78%, transparent);
  background: color-mix(in oklch, var(--ui-bg) 62%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 10%, transparent);
  animation: release-item-in 0.55s cubic-bezier(0.2, 0.8, 0.2, 1) both;
  animation-delay: calc(var(--i) * 70ms + 120ms);
  transition: background-color 0.25s;
}
.release-item:hover {
  background: color-mix(in oklch, var(--ui-bg-elevated) 72%, transparent);
}

.item-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  margin-top: 0.05rem;
  border-radius: 0.55rem;
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 24%, transparent);
}

.item-scope {
  display: inline-block;
  margin-bottom: 0.1rem;
  font-size: 0.58rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ui-primary);
}

.item-text {
  margin: 0;
  /* A stray URL in a highlight must wrap, not push a sideways scrollbar. */
  overflow-wrap: anywhere;
  font-size: 0.72rem;
  line-height: 1.45;
  color: var(--ui-text-muted);
}

.release-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.65rem 0.85rem 0.85rem;
  border-top: 1px solid color-mix(in oklch, var(--ui-border) 80%, transparent);
}

@media (max-width: 640px) {
  .release-banner {
    left: max(0.75rem, env(safe-area-inset-left));
    right: max(0.75rem, env(safe-area-inset-right));
    bottom: max(0.75rem, env(safe-area-inset-bottom));
    width: auto;
    max-height: calc(100vh - 1.5rem - env(safe-area-inset-bottom));
    max-height: calc(100dvh - 1.5rem - env(safe-area-inset-bottom));
  }

  .release-head {
    padding: 0.8rem 0.8rem 0.6rem;
    gap: 0.6rem;
  }

  .release-icon {
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 0.75rem;
  }

  .release-list {
    gap: 0.38rem;
    padding: 0 0.7rem 0.7rem;
  }

  .release-item {
    gap: 0.55rem;
    padding: 0.48rem 0.55rem;
    border-radius: 0.75rem;
  }

  .item-icon {
    width: 1.55rem;
    height: 1.55rem;
  }

  .item-text {
    font-size: 0.68rem;
    line-height: 1.35;
  }

  .release-foot {
    padding: 0.55rem 0.7rem 0.7rem;
  }
}

.release-link {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.68rem;
  font-weight: 600;
  color: var(--ui-primary);
  text-decoration: none;
  transition: color 0.2s, transform 0.2s;
}
.release-link:hover {
  color: color-mix(in oklch, var(--ui-primary) 82%, white);
  transform: translateX(1px);
}

.release-cta {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  border: 0;
  border-radius: 0.65rem;
  padding: 0.38rem 0.75rem;
  font: inherit;
  font-size: 0.68rem;
  font-weight: 650;
  color: black;
  cursor: pointer;
  background: linear-gradient(
    100deg,
    color-mix(in oklch, var(--ui-primary) 92%, white),
    color-mix(in oklch, var(--ui-primary) 72%, #a855f7)
  );
  box-shadow: 0 10px 24px -14px color-mix(in oklch, var(--ui-primary) 80%, transparent);
  transition: filter 0.2s, transform 0.2s;
}
.release-cta:hover {
  filter: brightness(1.06);
  transform: translateY(-1px);
}

.release-banner-enter-active {
  transition: opacity 0.45s ease, transform 0.55s cubic-bezier(0.2, 0.85, 0.25, 1);
}
.release-banner-leave-active {
  transition: opacity 0.28s ease, transform 0.32s ease;
}
.release-banner-enter-from,
.release-banner-leave-to {
  opacity: 0;
  transform: translateY(18px) scale(0.96);
}

@keyframes release-border-orbit {
  to { transform: rotate(360deg); }
}
@keyframes release-drift {
  0%, 100% { transform: translate(0, 0) scale(1); }
  50% { transform: translate(4%, -3%) scale(1.06); }
}
@keyframes release-sheen {
  0%, 58% { transform: translateX(-120%); }
  78%, 100% { transform: translateX(130%); }
}
@keyframes release-pulse {
  0%, 100% { opacity: 0.7; transform: scale(1); }
  50% { opacity: 1; transform: scale(1.06); }
}
@keyframes release-item-in {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: none; }
}

@media (prefers-reduced-motion: reduce) {
  .release-orbit-wrap::before {
    animation: none;
    transform: none;
    inset: 0;
    background: color-mix(in oklch, var(--ui-primary) 34%, var(--ui-border));
  }
  .orb, .release-icon, .release-icon::after, .release-shell::before, .release-item {
    animation: none !important;
  }
  .release-item:hover, .release-cta:hover, .release-link:hover {
    transform: none;
  }
}
</style>
