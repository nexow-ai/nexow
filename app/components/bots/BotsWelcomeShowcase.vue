<script setup lang="ts">
// First-run Bots welcome: an animated showcase of what bots can do, shown while the
// fleet is empty. CSS-only motion (same recipe as BotHub / EmptyHero), honouring
// prefers-reduced-motion. Scenes cycle so the pitch stays short and alive.
const emit = defineEmits<{
  create: []
  describe: []
  dismiss: []
}>()

const { t } = useI18n({ useScope: 'global' })

const SCENES = [
  { id: 'watch', icon: 'i-lucide-radar', titleKey: 'bots.welcome.scenes.watch.title', bodyKey: 'bots.welcome.scenes.watch.body' },
  { id: 'build', icon: 'i-lucide-wand-sparkles', titleKey: 'bots.welcome.scenes.build.title', bodyKey: 'bots.welcome.scenes.build.body' },
  { id: 'deliver', icon: 'i-lucide-bell-ring', titleKey: 'bots.welcome.scenes.deliver.title', bodyKey: 'bots.welcome.scenes.deliver.body' },
  { id: 'fleet', icon: 'i-lucide-orbit', titleKey: 'bots.welcome.scenes.fleet.title', bodyKey: 'bots.welcome.scenes.fleet.body' }
] as const

const scene = ref(0)
let timer: ReturnType<typeof setInterval> | null = null

function startCycle() {
  if (timer || import.meta.server) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  timer = setInterval(() => {
    scene.value = (scene.value + 1) % SCENES.length
  }, 4200)
}
function stopCycle() {
  if (timer) { clearInterval(timer); timer = null }
}

// Only cycle while anyone can actually see it. This mounts for a first-run user with no
// bots yet, inside the always-mounted Bots panel — so without a gate it cycles scenes
// forever behind a closed panel, for exactly the person who is deciding whether the app
// feels fast. Same visibility signal the composer uses; a closed panel is clipped to
// zero width, which useInViewport reports as not visible.
const root = ref<HTMLElement | null>(null)
const onScreen = useInViewport(root)
watch(onScreen, (visible) => {
  if (visible) startCycle()
  else stopCycle()
}, { immediate: true })
onBeforeUnmount(stopCycle)

function goTo(i: number) {
  scene.value = i
  // Restart the cycle so the user gets a full beat on the scene they picked.
  stopCycle()
  if (onScreen.value) startCycle()
}

const active = computed(() => SCENES[scene.value]!)
</script>

<template>
  <div ref="root" class="welcome relative flex min-h-0 flex-1 flex-col overflow-hidden">
    <button
      type="button"
      class="absolute right-2 top-2 z-20 rounded-md px-2 py-1 text-[11px] font-medium text-dimmed transition-colors hover:bg-elevated hover:text-muted"
      @click="emit('dismiss')"
    >
      {{ t('bots.welcome.skip') }}
    </button>

    <div class="flex min-h-0 flex-1 flex-col items-center gap-4 overflow-y-auto px-4 pb-5 pt-8 text-center">
      <!-- Animated stage: a living bot that watches, builds, delivers, and fleets. -->
      <div class="stage relative w-full max-w-[280px]" aria-hidden="true">
        <div class="stage-glow pointer-events-none absolute inset-0" />

        <svg class="relative mx-auto block h-auto w-full" viewBox="0 0 280 200" fill="none">
          <!-- Soft orbit guides -->
          <circle class="orbit" cx="140" cy="100" r="72" stroke="var(--ui-border)" stroke-width="1" stroke-dasharray="3 7" stroke-opacity="0.55" />
          <circle class="orbit orbit--slow" cx="140" cy="100" r="48" stroke="var(--ui-border)" stroke-width="1" stroke-dasharray="2 5" stroke-opacity="0.4" />

          <!-- Market source (left) -->
          <g class="node node--source" :class="{ 'node--lit': scene === 0 || scene === 1 }">
            <rect x="18" y="78" width="52" height="44" rx="12" class="node-plate" />
            <path d="M34 100h20M42 92v16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
            <text x="44" y="138" text-anchor="middle" class="node-caption">{{ t('bots.node.source') }}</text>
          </g>

          <!-- Trigger / heartbeat (top) -->
          <g class="node node--trigger" :class="{ 'node--lit': scene === 0 || scene === 3 }">
            <rect x="114" y="14" width="52" height="36" rx="12" class="node-plate" />
            <path d="M128 32h8l4-8 6 16 4-8h8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
            <text x="140" y="64" text-anchor="middle" class="node-caption">{{ t('bots.node.trigger') }}</text>
          </g>

          <!-- Center bot -->
          <g class="bot-core">
            <circle cx="140" cy="100" r="34" class="bot-halo" />
            <circle cx="140" cy="100" r="26" class="bot-body" />
            <!-- bot face -->
            <rect x="126" y="90" width="28" height="20" rx="7" fill="var(--ui-bg)" fill-opacity="0.55" />
            <circle cx="134" cy="100" r="2.2" fill="currentColor" />
            <circle cx="146" cy="100" r="2.2" fill="currentColor" />
            <path d="M134 107h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity="0.7" />
          </g>

          <!-- Inbox delivery (right-top) -->
          <g class="node node--inbox" :class="{ 'node--lit': scene === 2 || scene === 0 }">
            <rect x="210" y="48" width="52" height="40" rx="12" class="node-plate" />
            <path d="M222 62h28v16h-28z" stroke="currentColor" stroke-width="1.8" fill="none" />
            <path d="M222 62l14 10 14-10" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round" />
            <text x="236" y="104" text-anchor="middle" class="node-caption">{{ t('bots.node.outNotify') }}</text>
          </g>

          <!-- Widgets delivery (right-bottom) -->
          <g class="node node--widgets" :class="{ 'node--lit': scene === 2 || scene === 1 }">
            <rect x="210" y="118" width="52" height="40" rx="12" class="node-plate" />
            <rect x="222" y="128" width="12" height="18" rx="2" stroke="currentColor" stroke-width="1.6" fill="none" />
            <rect x="238" y="128" width="12" height="10" rx="2" stroke="currentColor" stroke-width="1.6" fill="none" />
            <rect x="238" y="142" width="12" height="4" rx="1" fill="currentColor" opacity="0.55" />
            <text x="236" y="174" text-anchor="middle" class="node-caption">{{ t('bots.node.outBus') }}</text>
          </g>

          <!-- Flow connectors -->
          <path class="flow" :class="{ 'flow--on': scene === 0 || scene === 1 }" d="M70 100 H106" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="4 5" />
          <path class="flow" :class="{ 'flow--on': scene === 0 || scene === 3 }" d="M140 50 V74" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="4 5" />
          <path class="flow" :class="{ 'flow--on': scene === 0 || scene === 2 }" d="M166 90 C186 78 196 72 210 68" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="4 5" fill="none" />
          <path class="flow" :class="{ 'flow--on': scene === 1 || scene === 2 }" d="M166 110 C186 122 196 132 210 138" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="4 5" fill="none" />

          <!-- Signal pulse traveling source → bot → inbox (watch / deliver scenes) -->
          <circle class="pulse" :class="{ 'pulse--run': scene === 0 || scene === 2 }" r="3.5" fill="currentColor">
            <animateMotion
              dur="2.4s"
              repeatCount="indefinite"
              path="M44 100 H140 C170 100 190 74 236 68"
            />
          </circle>

          <!-- Mini fleet dots (fleet scene) -->
          <g class="fleet-dots" :class="{ 'fleet-dots--on': scene === 3 }">
            <circle cx="92" cy="148" r="4" class="fleet-dot" style="--d: 0s" />
            <circle cx="112" cy="162" r="3.2" class="fleet-dot" style="--d: 0.35s" />
            <circle cx="140" cy="168" r="4.4" class="fleet-dot" style="--d: 0.7s" />
            <circle cx="168" cy="162" r="3.2" class="fleet-dot" style="--d: 1.05s" />
            <circle cx="188" cy="148" r="4" class="fleet-dot" style="--d: 1.4s" />
          </g>

          <!-- AI sparkles (build scene) -->
          <g class="sparkles" :class="{ 'sparkles--on': scene === 1 }">
            <path d="M88 56l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="currentColor" class="spark" style="--d: 0s" />
            <path d="M188 44l1.6 4 4 1.6-4 1.6-1.6 4-1.6-4-4-1.6 4-1.6z" fill="currentColor" class="spark" style="--d: 0.4s" />
            <path d="M168 148l1.4 3.4 3.4 1.4-3.4 1.4-1.4 3.4-1.4-3.4-3.4-1.4 3.4-1.4z" fill="currentColor" class="spark" style="--d: 0.8s" />
          </g>
        </svg>
      </div>

      <div class="flex w-full max-w-[300px] flex-col gap-1.5">
        <p class="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary/80">
          {{ t('bots.welcome.eyebrow') }}
        </p>
        <h2 class="text-lg font-semibold tracking-tight text-highlighted">
          {{ t('bots.welcome.title') }}
        </h2>
        <p class="text-[13px] leading-snug text-muted">
          {{ t('bots.welcome.subtitle') }}
        </p>
      </div>

      <!-- Cycling capability card -->
      <div class="scene-card relative w-full max-w-[300px] overflow-hidden rounded-xl border border-default bg-elevated/40 px-3.5 py-3 text-left">
        <Transition name="scene-swap" mode="out-in">
          <div :key="active.id" class="flex items-start gap-2.5">
            <span class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <UIcon :name="active.icon" class="size-4" />
            </span>
            <div class="min-w-0 flex-1">
              <p class="text-[13px] font-semibold text-highlighted">{{ t(active.titleKey) }}</p>
              <p class="mt-0.5 text-[12px] leading-snug text-muted">{{ t(active.bodyKey) }}</p>
            </div>
          </div>
        </Transition>

        <div class="mt-3 flex items-center justify-center gap-1.5">
          <button
            v-for="(s, i) in SCENES"
            :key="s.id"
            type="button"
            class="scene-dot"
            :class="{ 'scene-dot--on': i === scene }"
            :aria-label="t(s.titleKey)"
            :aria-current="i === scene ? 'true' : undefined"
            @click="goTo(i)"
          />
        </div>
      </div>

      <div class="flex w-full max-w-[300px] flex-col gap-2 pt-1">
        <UButton
          block
          icon="i-lucide-plus"
          :label="t('bots.welcome.cta')"
          color="primary"
          variant="solid"
          size="sm"
          @click="emit('create')"
        />
        <UButton
          block
          icon="i-lucide-wand-sparkles"
          :label="t('bots.welcome.ctaAi')"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="emit('describe')"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.welcome {
  animation: welcome-in 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes welcome-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: none; }
}

.stage-glow {
  background: radial-gradient(circle at 50% 48%, color-mix(in oklch, var(--ui-primary) 16%, transparent), transparent 62%);
}

.orbit {
  animation: orbit-drift 14s linear infinite;
  transform-origin: 140px 100px;
}
.orbit--slow {
  animation-duration: 22s;
  animation-direction: reverse;
}
@keyframes orbit-drift {
  to { stroke-dashoffset: -80; }
}

.bot-core {
  color: var(--ui-primary);
}
.bot-halo {
  fill: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  transform-box: fill-box;
  transform-origin: center;
  animation: halo-breathe 3.2s ease-in-out infinite;
}
.bot-body {
  fill: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  stroke: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  stroke-width: 1.6;
  animation: bot-glow 3.2s ease-in-out infinite;
}
@keyframes halo-breathe {
  0%, 100% { opacity: 0.55; transform: scale(0.92); }
  50% { opacity: 1; transform: scale(1.12); }
}
@keyframes bot-glow {
  0%, 100% {
    filter: drop-shadow(0 0 6px color-mix(in oklch, var(--ui-primary) 35%, transparent));
  }
  50% {
    filter: drop-shadow(0 0 14px color-mix(in oklch, var(--ui-primary) 65%, transparent));
  }
}

.node {
  color: var(--ui-text-dimmed);
  transition: color 0.45s ease, opacity 0.45s ease;
  opacity: 0.55;
}
.node--lit {
  color: var(--ui-primary);
  opacity: 1;
}
.node-plate {
  fill: color-mix(in oklch, var(--ui-bg-elevated) 80%, transparent);
  stroke: color-mix(in oklch, currentColor 45%, var(--ui-border));
  stroke-width: 1.4;
}
.node-caption {
  fill: var(--ui-text-dimmed);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.node--lit .node-caption {
  fill: var(--ui-text-muted);
}

.flow {
  color: var(--ui-primary);
  opacity: 0.12;
  transition: opacity 0.45s ease;
}
.flow--on {
  opacity: 0.7;
  animation: flow-dash 1.1s linear infinite;
}
@keyframes flow-dash {
  to { stroke-dashoffset: -18; }
}

.pulse {
  color: var(--ui-primary);
  opacity: 0;
}
.pulse--run {
  opacity: 0.95;
  filter: drop-shadow(0 0 4px color-mix(in oklch, var(--ui-primary) 70%, transparent));
}

.fleet-dots {
  color: var(--ui-primary);
  opacity: 0;
  transition: opacity 0.4s ease;
}
.fleet-dots--on {
  opacity: 1;
}
.fleet-dot {
  fill: currentColor;
  opacity: 0.35;
  transform-box: fill-box;
  transform-origin: center;
  animation: fleet-ping 1.8s ease-in-out infinite;
  animation-delay: var(--d);
}
@keyframes fleet-ping {
  0%, 100% { opacity: 0.3; }
  50% { opacity: 1; }
}

.sparkles {
  color: var(--ui-primary);
  opacity: 0;
  transition: opacity 0.35s ease;
}
.sparkles--on {
  opacity: 1;
}
.spark {
  transform-origin: center;
  animation: spark-pop 1.6s ease-in-out infinite;
  animation-delay: var(--d);
}
@keyframes spark-pop {
  0%, 100% { opacity: 0.35; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.15); }
}

.scene-dot {
  height: 6px;
  width: 6px;
  border-radius: 999px;
  background: var(--ui-border);
  transition: width 0.25s ease, background-color 0.25s ease;
}
.scene-dot--on {
  width: 16px;
  background: var(--ui-primary);
}

.scene-swap-enter-active,
.scene-swap-leave-active {
  transition: opacity 0.25s ease, transform 0.25s ease;
}
.scene-swap-enter-from {
  opacity: 0;
  transform: translateY(4px);
}
.scene-swap-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .welcome,
  .orbit,
  .bot-halo,
  .bot-body,
  .flow--on,
  .pulse--run,
  .fleet-dot,
  .spark,
  .scene-swap-enter-active,
  .scene-swap-leave-active {
    animation: none !important;
    transition: none !important;
  }
  .pulse--run { opacity: 0; }
  .fleet-dots--on .fleet-dot { opacity: 0.75; }
  .sparkles--on .spark { opacity: 0.85; }
}
</style>
