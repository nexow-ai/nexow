<script setup lang="ts">
// The 4-digit PIN input surface shared by the lock-screen glass and the settings
// dialogs: four state dots over a round glass keypad. Digits arrive from the
// on-screen keys or a physical keyboard (top row + numpad); the pad auto-submits
// on the 4th digit — parents decide what "submit" means and call reset()/shake()
// on us for the failure choreography. Deliberately plain <button>s: this must
// render identically inside the pre-boot overlay and a settings modal, with no
// framework chrome between the user and the keypad.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const { t } = useI18n({ useScope: 'global' })
// A PIN pad is the one place in the app where the user is typing blind — the dots
// hide what they entered — so key feedback is worth more here than anywhere else.
const { haptic } = useHaptics()

const props = withDefaults(
  defineProps<{
    /** Grey the pad out and ignore input (cooldown, busy sweep). */
    disabled?: boolean
    /** Pulse the dots while the KDF runs so the ~½s verify reads as work. */
    verifying?: boolean
    /** Smaller keys for dialogs (the lock screen uses the full size). */
    compact?: boolean
    /** 'glass': white on the lock screen's dark frosted glass. 'theme': the app's
     *  own surface and accent, for the PIN dialogs opened from Settings. */
    tone?: 'glass' | 'theme'
  }>(),
  { disabled: false, verifying: false, compact: false, tone: 'glass' }
)

const emit = defineEmits<{ submit: [pin: string] }>()

const digits = ref('')
const shaking = ref(false)
let submitTimer: ReturnType<typeof setTimeout> | null = null
let shakeTimer: ReturnType<typeof setTimeout> | null = null

const KEYPAD_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9']
]

const locked = computed(() => props.disabled || props.verifying)

function push(d: string): void {
  if (locked.value || shaking.value || digits.value.length >= 4) return
  digits.value += d
  haptic('tap')
  if (digits.value.length === 4) {
    // Let the 4th dot paint before the parent starts the (CPU-heavy) verify.
    submitTimer = setTimeout(() => emit('submit', digits.value), 140)
  }
}

function pop(): void {
  if (locked.value || shaking.value) return
  digits.value = digits.value.slice(0, -1)
  haptic('tap')
}

/** Route one keyboard event into the pad. Returns true when consumed, so the
 *  lock screen's window-capture blocker knows it handled a real key. */
function handleKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false
  if (/^[0-9]$/.test(e.key)) {
    push(e.key)
    return true
  }
  if (e.key === 'Backspace' || e.key === 'Delete') {
    pop()
    return true
  }
  return false
}

// Physical-keyboard input works WITHOUT the pad holding focus: while mounted we
// listen on document, so the user can just start typing. Both current hosts (the
// lock overlay and the settings dialog) instead route keys through handleKey()
// from a window-CAPTURE listener — they must also keep PIN digits away from the
// app's global shortcut layer — and their stopImmediatePropagation means the
// event never reaches this listener, so digits are never counted twice.
function onDocumentKeydown(e: KeyboardEvent): void {
  if (handleKey(e)) e.preventDefault()
}

onMounted(() => document.addEventListener('keydown', onDocumentKeydown))

function reset(): void {
  if (submitTimer) clearTimeout(submitTimer)
  submitTimer = null
  digits.value = ''
}

/** Wrong-PIN choreography: shake the dots, then clear for the next try. */
function shake(): void {
  shaking.value = true
  haptic('error')
  if (shakeTimer) clearTimeout(shakeTimer)
  shakeTimer = setTimeout(() => {
    shaking.value = false
    reset()
  }, 450)
}

defineExpose({ handleKey, reset, shake })

watch(
  () => props.disabled,
  (v) => {
    if (v) reset()
  }
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocumentKeydown)
  if (submitTimer) clearTimeout(submitTimer)
  if (shakeTimer) clearTimeout(shakeTimer)
})

const keyClass = computed(() => [
  'flex items-center justify-center rounded-full tabular-nums select-none',
  'transition-all duration-150 ease-out active:scale-90',
  'disabled:pointer-events-none disabled:opacity-30',
  props.tone === 'theme'
    ? [
        'border border-default bg-elevated/60 font-normal text-highlighted',
        'hover:border-accented hover:bg-elevated active:bg-accented',
        'focus-visible:outline-2 focus-visible:outline-primary/60'
      ]
    : [
        'border border-neutral-400/20 bg-neutral-400/[0.05] font-light text-white/90',
        'hover:border-neutral-300/35 hover:bg-neutral-400/[0.14] active:bg-neutral-300/25',
        'focus-visible:outline focus-visible:outline-1 focus-visible:outline-neutral-300/40'
      ],
  props.compact ? 'size-12 text-lg' : 'size-16 text-xl'
])

/** One of the four dots: shaking (wrong), filled, or waiting. */
function dotClass(i: number): string {
  if (shaking.value) return 'border-red-400 bg-red-400/90 shadow-[0_0_14px_rgba(248,113,113,0.55)]'
  const filled = i <= digits.value.length
  if (props.tone === 'theme') {
    return filled ? 'scale-110 border-primary bg-primary' : 'border-accented bg-transparent'
  }
  return filled
    ? 'scale-110 border-neutral-200 bg-neutral-200 shadow-[0_0_12px_rgba(163,163,163,0.45)]'
    : 'border-neutral-400/35 bg-neutral-400/10'
}
</script>

<template>
  <div class="flex flex-col items-center">
    <!-- The four state dots -->
    <div
      class="flex items-center justify-center gap-4"
      :class="[shaking ? 'applock-shake' : '', verifying ? 'animate-pulse' : '', 'motion-reduce:animate-none']"
      aria-hidden="true"
    >
      <span
        v-for="i in 4"
        :key="i"
        class="size-3 rounded-full border transition-all duration-150 ease-out"
        :class="dotClass(i)"
      />
    </div>

    <!-- The keypad -->
    <div :class="['mt-7 grid grid-cols-3', compact ? 'gap-2.5' : 'gap-3.5']">
      <template v-for="row in KEYPAD_ROWS" :key="row[0]">
        <button v-for="d in row" :key="d" type="button" :class="keyClass" :disabled="locked" @click="push(d)">
          {{ d }}
        </button>
      </template>
      <!-- bottom row: parents drop a link (e.g. “forgot?”) into the empty slot -->
      <div class="flex items-center justify-center">
        <slot name="bottom-left" />
      </div>
      <button type="button" :class="keyClass" :disabled="locked" @click="push('0')">0</button>
      <button
        type="button"
        :class="keyClass"
        :disabled="locked || !digits.length"
        :aria-label="t('account.appLock.pad.backspace')"
        @click="pop()"
      >
        <UIcon name="i-lucide-delete" :class="compact ? 'size-4' : 'size-5'" />
      </button>
    </div>
  </div>
</template>

<style scoped>
@keyframes applock-shake {
  10%,
  90% {
    transform: translateX(-1px);
  }
  20%,
  80% {
    transform: translateX(2px);
  }
  30%,
  50%,
  70% {
    transform: translateX(-4px);
  }
  40%,
  60% {
    transform: translateX(4px);
  }
}
.applock-shake {
  animation: applock-shake 0.45s cubic-bezier(0.36, 0.07, 0.19, 0.97) both;
}
@media (prefers-reduced-motion: reduce) {
  .applock-shake {
    animation: none;
  }
}
</style>
