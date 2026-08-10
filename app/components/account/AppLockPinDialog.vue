<script setup lang="ts">
// The settings-side PIN dialog: one component drives all three flows —
//   enable  : choose PIN → confirm PIN → rotate the vault onto it
//   change  : current PIN → new PIN → confirm → rotate onto the new one
//   disable : current PIN → rotate back onto a plain key
// Wrong entries share the SAME persisted throttle as the lock screen (this
// dialog must not be a cheaper guessing oracle), and the confirm-mismatch case
// restarts PIN choice rather than trusting either entry. Styled as a small
// sibling of the lock glass so the PIN surface always looks like "the lock".
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const { t } = useI18n({ useScope: 'global' })
const appLock = useAppLock()

const props = defineProps<{
  open: boolean
  mode: 'enable' | 'change' | 'disable'
}>()

const emit = defineEmits<{ 'update:open': [v: boolean]; done: [] }>()

type Step = 'current' | 'new' | 'confirm'
const STEPS: Record<typeof props.mode, Step[]> = {
  enable: ['new', 'confirm'],
  change: ['current', 'new', 'confirm'],
  disable: ['current']
}

// Plain ref (useTemplateRef breaks mountSuspended); typed to the pad's exposed API.
const pad = ref<{ handleKey: (e: KeyboardEvent) => boolean; reset: () => void; shake: () => void } | null>(null)
const stepIndex = ref(0)
const entered = ref<Partial<Record<Step, string>>>({})
const error = ref<'wrong' | 'mismatch' | 'failed' | null>(null)
const verifying = ref(false)

const steps = computed(() => STEPS[props.mode])
const step = computed<Step>(() => steps.value[stepIndex.value] ?? 'current')

// ---- cooldown (shared throttle with the lock screen) -------------------------
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
const cooldownLeft = computed(() => Math.max(0, Math.ceil((appLock.cooldownUntil.value - now.value) / 1000)))
const coolingDown = computed(() => cooldownLeft.value > 0)

function close(): void {
  if (verifying.value || appLock.busy.value) return
  emit('update:open', false)
}

// Keys go through a window-CAPTURE handler (same shape as the lock overlay) so
// PIN digits can't also reach the app's document-level shortcut layer — bare
// digits switch screens there, and relying on "a panel is open" to suppress that
// would make this dialog's correctness depend on where it was opened from.
function onWindowKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopImmediatePropagation()
    e.preventDefault()
    close()
    return
  }
  if (pad.value?.handleKey(e)) {
    e.stopImmediatePropagation()
    e.preventDefault()
  }
}

// Every open starts a fresh entry — a half-finished PIN must never persist
// across closes — and only an open dialog owns the keyboard or ticks the
// cooldown countdown. `immediate` so a dialog that mounts ALREADY open still
// binds its keys, rather than depending on the parent toggling it after mount.
watch(
  () => props.open,
  (v) => {
    stepIndex.value = 0
    entered.value = {}
    error.value = null
    // `immediate` runs during setup, which can be the server — no `window` there.
    if (!import.meta.client) return
    if (v) {
      window.addEventListener('keydown', onWindowKeydown, true)
      if (!ticker) ticker = setInterval(() => (now.value = Date.now()), 500)
    } else {
      window.removeEventListener('keydown', onWindowKeydown, true)
      if (ticker) {
        clearInterval(ticker)
        ticker = null
      }
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown, true)
  if (ticker) clearInterval(ticker)
})

const title = computed(() => t(`account.appLock.dialog.${props.mode}Title`))
const prompt = computed(() => {
  if (coolingDown.value) return t('account.appLock.overlay.cooldown', { s: cooldownLeft.value })
  if (error.value === 'wrong') return t('account.appLock.overlay.wrong')
  if (error.value === 'mismatch') return t('account.appLock.dialog.mismatch')
  if (error.value === 'failed') return t('account.appLock.dialog.failed')
  return t(`account.appLock.dialog.step.${step.value}`)
})

async function onSubmit(pin: string): Promise<void> {
  if (verifying.value) return
  verifying.value = true
  error.value = null
  try {
    if (step.value === 'current') {
      // Disable is a single step: the verify and the rotation are one call.
      const res = props.mode === 'disable' ? await appLock.disable(pin) : await appLock.verify(pin)
      if (!res.ok) {
        error.value = 'wrong'
        now.value = Date.now()
        pad.value?.shake()
        return
      }
      if (props.mode === 'disable') {
        emit('update:open', false)
        emit('done')
        return
      }
      entered.value.current = pin
      advance()
      return
    }
    if (step.value === 'new') {
      entered.value.new = pin
      advance()
      return
    }
    // confirm
    if (pin !== entered.value.new) {
      error.value = 'mismatch'
      // Neither entry can be trusted after a mismatch — restart the choice.
      stepIndex.value = steps.value.indexOf('new')
      entered.value.new = undefined
      pad.value?.shake()
      return
    }
    await finish(pin)
  } catch {
    error.value = 'failed'
    pad.value?.shake()
  } finally {
    verifying.value = false
  }
}

function advance(): void {
  stepIndex.value += 1
  pad.value?.reset()
}

async function finish(pin: string): Promise<void> {
  try {
    if (props.mode === 'enable') {
      await appLock.enable(pin)
    } else if (props.mode === 'change') {
      await appLock.changePin(entered.value.current ?? '', pin)
    }
    emit('update:open', false)
    emit('done')
  } catch {
    error.value = 'failed'
    pad.value?.shake()
  }
}

const busy = computed(() => verifying.value || appLock.busy.value)
</script>

<template>
  <Teleport to="body">
    <Transition name="applock-dialog" appear>
      <div
        v-if="open"
        class="fixed inset-0 z-[10050] flex items-center justify-center"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
      >
        <div class="absolute inset-0 bg-black/55 backdrop-blur-md" @click="close()" />
        <div
          class="relative mx-4 w-full max-w-[19rem] rounded-3xl border border-neutral-400/20 bg-neutral-950/85 px-7 pb-7 pt-8 shadow-2xl shadow-black/50 ring-1 ring-black/40 backdrop-blur-2xl"
        >
          <div
            class="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-neutral-300/35 to-transparent"
          />
          <div class="flex flex-col items-center">
            <div class="flex size-11 items-center justify-center rounded-xl border border-neutral-400/20 bg-neutral-400/[0.07]">
              <UIcon
                :name="mode === 'disable' ? 'i-lucide-lock-open' : 'i-lucide-lock-keyhole'"
                class="size-5 text-white/85"
              />
            </div>
            <h2 class="mt-4 text-base font-semibold tracking-tight text-white">{{ title }}</h2>
            <p
              class="mt-1 min-h-4 text-center text-xs transition-colors duration-200"
              :class="
                coolingDown
                  ? 'text-amber-300/90'
                  : error === 'wrong' || error === 'mismatch' || error === 'failed'
                    ? 'text-red-300/90'
                    : 'text-white/55'
              "
              aria-live="polite"
            >
              {{ busy && !verifying ? t('account.appLock.dialog.securing') : prompt }}
            </p>

            <AccountAppLockPinPad
              ref="pad"
              class="mt-5"
              compact
              :disabled="coolingDown"
              :verifying="busy"
              @submit="onSubmit"
            />

            <button
              type="button"
              class="mt-5 rounded-md px-3 py-1.5 text-xs text-white/50 transition-colors hover:text-white/80 disabled:opacity-40"
              :disabled="busy"
              @click="close()"
            >
              {{ t('account.appLock.dialog.cancel') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.applock-dialog-enter-active,
.applock-dialog-leave-active {
  transition: opacity 0.22s ease;
}
.applock-dialog-enter-from,
.applock-dialog-leave-to {
  opacity: 0;
}
</style>
