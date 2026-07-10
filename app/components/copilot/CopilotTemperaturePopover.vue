<script setup lang="ts">
// Temperature picker — accent gradient level bar. Each segment snaps to a decile;
// the active notch glows on the track.
const props = defineProps<{
  modelValue: number
}>()

const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

const { t } = useI18n()
const open = ref(false)

const LEVELS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] as const

const activeIndex = computed(() => {
  const idx = LEVELS.findIndex((v) => Math.abs(v - props.modelValue) < 0.001)
  if (idx >= 0) return idx
  let best = 0
  for (let i = 1; i < LEVELS.length; i++) {
    if (Math.abs(LEVELS[i]! - props.modelValue) < Math.abs(LEVELS[best]! - props.modelValue)) best = i
  }
  return best
})

const levelName = computed(() => {
  const v = props.modelValue
  if (v <= 0.2) return t('copilot.controls.tempFrost')
  if (v <= 0.4) return t('copilot.controls.tempCool')
  if (v <= 0.6) return t('copilot.controls.tempBalanced')
  if (v <= 0.8) return t('copilot.controls.tempWarm')
  return t('copilot.controls.tempHot')
})

const thumbLeft = computed(() => `${(activeIndex.value / (LEVELS.length - 1)) * 100}%`)

function pick(value: number) {
  emit('update:modelValue', value)
}
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: 'top', align: 'end' }">
    <button
      type="button"
      class="composer-toggle temp-trigger"
      :class="{ 'composer-toggle-on': open }"
      :aria-label="t('copilot.controls.temperature')"
      :title="t('copilot.controls.temperatureHint')"
    >
      <UIcon name="i-lucide-thermometer" class="size-3.5" />
      <span class="composer-toggle-label">{{ levelName }}</span>
    </button>

    <template #content>
      <div class="temp-panel">
        <div class="flex items-center justify-between gap-2">
          <p class="text-xs font-semibold text-highlighted">{{ $t('copilot.controls.temperature') }}</p>
          <span class="font-mono text-[10px] text-muted">{{ Math.round(modelValue * 100) }}%</span>
        </div>
        <p class="text-[10px] leading-relaxed text-dimmed">{{ $t('copilot.controls.temperatureAbout') }}</p>
        <p class="text-[10px] font-medium text-muted">{{ levelName }}</p>

        <div class="temp-track-wrap">
          <div class="temp-track" role="slider" :aria-valuenow="modelValue" aria-valuemin="0" aria-valuemax="1">
            <div class="temp-gradient" />
            <div class="temp-glow" :style="{ left: thumbLeft }" />
            <button
              v-for="(level, i) in LEVELS"
              :key="level"
              type="button"
              class="temp-notch"
              :class="{ 'temp-notch-active': i === activeIndex }"
              :style="{ left: `${(i / (LEVELS.length - 1)) * 100}%` }"
              :aria-label="$t('copilot.controls.temperatureValue', { value: Math.round(level * 100) })"
              @click="pick(level)"
            />
          </div>
          <div class="flex justify-between text-[9px] font-medium uppercase tracking-wide text-dimmed">
            <span>{{ $t('copilot.controls.tempCoolLabel') }}</span>
            <span>{{ $t('copilot.controls.tempHotLabel') }}</span>
          </div>
        </div>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.temp-panel {
  width: 13.5rem;
  padding: 0.65rem 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.temp-track-wrap {
  margin-top: 0.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.temp-track {
  position: relative;
  height: 1.75rem;
  border-radius: 9999px;
  overflow: visible;
}

.temp-gradient {
  position: absolute;
  inset: 0.55rem 0;
  border-radius: 9999px;
  background: linear-gradient(
    90deg,
    color-mix(in oklch, var(--ui-primary) 12%, var(--ui-bg-elevated)),
    color-mix(in oklch, var(--ui-primary) 42%, var(--ui-bg-elevated)),
    color-mix(in oklch, var(--ui-primary) 78%, transparent),
    var(--ui-primary)
  );
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 25%, var(--ui-border));
}

.temp-glow {
  position: absolute;
  top: 50%;
  width: 0.55rem;
  height: 0.55rem;
  border-radius: 9999px;
  background: var(--ui-text-highlighted);
  box-shadow:
    0 0 0 2px color-mix(in oklch, var(--ui-primary) 75%, var(--ui-bg)),
    0 0 10px color-mix(in oklch, var(--ui-primary) 55%, transparent);
  transform: translate(-50%, -50%);
  pointer-events: none;
  transition: left 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.temp-notch {
  position: absolute;
  top: 50%;
  width: 1.25rem;
  height: 1.25rem;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  transform: translate(-50%, -50%);
  cursor: pointer;
}

.temp-notch::after {
  content: '';
  display: block;
  width: 0.35rem;
  height: 0.35rem;
  margin: 0 auto;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-bg) 50%, transparent);
  transition: transform 0.15s, background 0.15s;
}

.temp-notch:hover::after {
  transform: scale(1.35);
  background: color-mix(in oklch, var(--ui-bg) 85%, transparent);
}

.temp-notch-active::after {
  width: 0.45rem;
  height: 0.45rem;
  background: var(--ui-text-highlighted);
  box-shadow: 0 0 6px color-mix(in oklch, var(--ui-primary) 65%, transparent);
}

/* Shared pill styles (mirrors CopilotChatTab composer toggles). */
.composer-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  background: transparent;
  padding: 0.15rem 0.5rem;
  font-size: 10.5px;
  font-weight: 550;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}

.composer-toggle:hover {
  color: var(--ui-text-muted);
  border-color: var(--ui-border-accented);
}

.composer-toggle-on,
.temp-trigger.composer-toggle-on {
  border-color: var(--ui-text-highlighted);
  background: var(--ui-text-highlighted);
  color: var(--ui-bg);
}

.composer-toggle-on:hover {
  color: var(--ui-bg);
  border-color: var(--ui-text-highlighted);
}
</style>
