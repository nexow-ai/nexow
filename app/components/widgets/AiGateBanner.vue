<script setup lang="ts">
// Guided gate when AI can't run yet: add your own model key (Connectors → AI) or sign
// in to use Nexow's models on credits. Shared by PromptPanel (proactive), PromptChat
// (after a 401 from platform mode) and the Copilot timeline.
import { nexowRef } from '~/ai/models'
import { useAiModel } from '~/composables/ai/useAiModel'

defineOptions({ inheritAttrs: false })

/** The useAiModel surface the gate is for ('copilot' from the Copilot timeline). */
const props = withDefaults(defineProps<{ surface?: string }>(), { surface: 'builder' })

// Emitted once the user has actually resolved the gate (switched to a Nexow model) —
// hosts that gate a specific failed turn (PromptChat) use this to retry it.
// PromptPanel's proactive banner ignores it: its own reactive `needsAiGate` closes
// the gate as soon as the pick or the keys change.
const emit = defineEmits<{ resolved: [] }>()

const auth = useAuth()
const { openAuth } = useAuthModal()
const { openConnectorsTab } = useVenueConnectorLink()
const selection = useAiModel(props.surface)

function usePlatform() {
  selection.ref.value = nexowRef('text')
  emit('resolved')
}
</script>

<template>
  <div v-bind="$attrs">
    <div class="gen-nudge-orbit shrink-0 rounded-xl">
    <div class="gen-nudge rounded-[calc(0.75rem-1px)] p-2.5 text-xs">
      <div class="flex items-start gap-2">
        <span class="gen-nudge-icon flex size-8 shrink-0 items-center justify-center rounded-lg">
          <UIcon name="i-lucide-sparkles" class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-[13px] font-semibold leading-snug text-highlighted">{{ $t('widget.needKey.title') }}</p>
          <p class="mt-0.5 text-[11px] leading-relaxed text-muted">{{ $t('widget.needKey.body') }}</p>
        </div>
      </div>

      <div class="mt-2.5 flex flex-col gap-2">
        <div class="gen-nudge-option rounded-lg border p-2">
          <div class="flex items-start gap-2">
            <span class="gen-nudge-option-icon gen-nudge-option-icon--key flex size-7 shrink-0 items-center justify-center rounded-md">
              <UIcon name="i-lucide-key-round" class="size-3.5" />
            </span>
            <div class="min-w-0 flex-1">
              <p class="text-[12px] font-medium text-highlighted">{{ $t('widget.needKey.optionKeyTitle') }}</p>
              <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ $t('widget.needKey.optionKeyHint') }}</p>
              <button
                type="button"
                class="gen-nudge-btn gen-nudge-btn--key mt-1.5"
                @click="openConnectorsTab('ai')"
              >
                <UIcon name="i-lucide-key-round" class="size-3.5" />
                <span>{{ $t('widget.needKey.cta') }}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="gen-nudge-divider flex items-center gap-2 text-[10px] font-medium uppercase tracking-wide text-dimmed">
          <span class="h-px flex-1 bg-default" />
          <span>{{ $t('account.auth.or') }}</span>
          <span class="h-px flex-1 bg-default" />
        </div>

        <div class="gen-nudge-option rounded-lg border p-2">
          <div class="flex items-start gap-2">
            <span
              class="gen-nudge-option-icon flex size-7 shrink-0 items-center justify-center rounded-md"
              :class="auth.isAuthenticated.value ? 'gen-nudge-option-icon--platform' : 'gen-nudge-option-icon--auth'"
            >
              <UIcon
                :name="auth.isAuthenticated.value ? 'i-lucide-zap' : 'i-lucide-log-in'"
                class="size-3.5"
              />
            </span>
            <div class="min-w-0 flex-1">
              <template v-if="auth.isAuthenticated.value">
                <p class="text-[12px] font-medium text-highlighted">{{ $t('widget.needKey.optionPlatformTitle') }}</p>
                <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ $t('widget.needKey.optionPlatformHint') }}</p>
                <button
                  type="button"
                  class="gen-nudge-btn gen-nudge-btn--platform mt-1.5"
                  @click="usePlatform"
                >
                  <UIcon name="i-lucide-zap" class="size-3.5" />
                  <span>{{ $t('widget.needKey.platformCta') }}</span>
                </button>
              </template>
              <template v-else>
                <p class="text-[12px] font-medium text-highlighted">{{ $t('widget.needKey.optionAuthTitle') }}</p>
                <p class="mt-0.5 text-[11px] leading-snug text-dimmed">{{ $t('widget.needKey.optionAuthHint') }}</p>
                <button
                  type="button"
                  class="gen-nudge-btn gen-nudge-btn--auth mt-1.5"
                  @click="openAuth('email')"
                >
                  <UIcon name="i-lucide-sparkles" class="size-3.5" />
                  <span>{{ $t('widget.needKey.authCta') }}</span>
                </button>
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>
    </div>

  </div>
</template>

<style scoped>
.gen-nudge-orbit {
  position: relative;
  padding: 1px;
  overflow: hidden;
  isolation: isolate;
}

.gen-nudge-orbit::before {
  content: '';
  position: absolute;
  inset: -120%;
  background: conic-gradient(
    from 0deg,
    color-mix(in oklch, #facc15 18%, transparent),
    color-mix(in oklch, var(--ui-border) 55%, transparent) 120deg,
    color-mix(in oklch, var(--ui-border) 55%, transparent) 220deg,
    #fde047 270deg,
    #fef08a 285deg,
    #facc15 300deg,
    #fde047 315deg,
    color-mix(in oklch, var(--ui-border) 55%, transparent) 340deg,
    color-mix(in oklch, #facc15 18%, transparent) 360deg
  );
  animation: gen-nudge-orbit-spin 2.8s linear infinite;
  pointer-events: none;
  z-index: 0;
}

.gen-nudge {
  position: relative;
  z-index: 1;
  overflow: hidden;
  background-color: var(--ui-bg-elevated);
  background-image:
    radial-gradient(circle at 0% 0%, color-mix(in oklch, #facc15 12%, var(--ui-bg-elevated)), var(--ui-bg-elevated) 42%),
    radial-gradient(circle at 100% 100%, color-mix(in oklch, #b072ff 8%, var(--ui-bg-elevated)), var(--ui-bg-elevated) 48%);
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, white 14%, transparent),
    0 12px 28px -18px color-mix(in oklch, #facc15 35%, transparent);
}

.gen-nudge::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    115deg,
    transparent 38%,
    color-mix(in oklch, white 12%, transparent) 50%,
    transparent 62%
  );
  transform: translateX(-120%);
  animation: gen-nudge-sheen 5.5s ease-in-out infinite;
  pointer-events: none;
  z-index: 0;
}

.gen-nudge > * {
  position: relative;
  z-index: 1;
}

.gen-nudge-icon {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, var(--ui-bg-elevated));
  border: 1px solid color-mix(in oklch, var(--ui-primary) 28%, transparent);
  box-shadow: 0 6px 16px -10px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}

.gen-nudge-option {
  border-color: var(--ui-border);
  background: var(--ui-bg);
}

.gen-nudge-option-icon {
  border: 1px solid transparent;
}

.gen-nudge-option-icon--key {
  color: #22d3ee;
  background: color-mix(in oklch, #22d3ee 14%, var(--ui-bg));
  border-color: color-mix(in oklch, #22d3ee 28%, transparent);
}

.gen-nudge-option-icon--auth {
  color: #b072ff;
  background: color-mix(in oklch, #b072ff 14%, var(--ui-bg));
  border-color: color-mix(in oklch, #b072ff 28%, transparent);
}

.gen-nudge-option-icon--platform {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, var(--ui-bg));
  border-color: color-mix(in oklch, var(--ui-primary) 28%, transparent);
}

.gen-nudge-btn {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.4rem 0.8rem;
  border-radius: 0.55rem;
  border: 0;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: -0.01em;
  cursor: pointer;
  transition: filter 0.2s, transform 0.2s;
}

.gen-nudge-btn::after {
  content: '';
  position: absolute;
  top: 0;
  left: -60%;
  width: 45%;
  height: 100%;
  background: linear-gradient(100deg, transparent, rgba(255, 255, 255, 0.55), transparent);
  transform: skewX(-18deg);
  animation: gen-nudge-btn-sheen 4.2s ease-in-out infinite;
  pointer-events: none;
}

.gen-nudge-btn--key {
  color: #04121b;
  background: linear-gradient(100deg, #22d3ee, #0ea5e9 42%, #06b6d4);
  box-shadow:
    0 10px 24px -12px rgba(34, 211, 238, 0.8),
    inset 0 1px 0 rgba(255, 255, 255, 0.42);
}

.gen-nudge-btn--auth {
  color: #12061f;
  background: linear-gradient(100deg, #d8b4fe, #b072ff 40%, #8b5cf6);
  box-shadow:
    0 10px 24px -12px rgba(176, 114, 255, 0.8),
    inset 0 1px 0 rgba(255, 255, 255, 0.42);
}

.gen-nudge-btn--platform {
  color: #04121b;
  background: linear-gradient(100deg, #22d3ee, #5b8cff 46%, #b072ff);
  box-shadow:
    0 10px 24px -12px rgba(91, 140, 255, 0.75),
    inset 0 1px 0 rgba(255, 255, 255, 0.42);
}

.gen-nudge-btn:hover {
  filter: brightness(1.08);
  transform: translateY(-1px);
}

.gen-nudge-btn:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 80%, white);
  outline-offset: 2px;
}

@keyframes gen-nudge-orbit-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes gen-nudge-sheen {
  0%, 58% {
    transform: translateX(-120%);
  }
  78%, 100% {
    transform: translateX(120%);
  }
}

@keyframes gen-nudge-btn-sheen {
  0%, 62% {
    left: -60%;
  }
  84%, 100% {
    left: 130%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gen-nudge-orbit::before,
  .gen-nudge::before,
  .gen-nudge-btn::after {
    animation: none !important;
  }

  .gen-nudge-btn:hover {
    transform: none;
  }
}
</style>
