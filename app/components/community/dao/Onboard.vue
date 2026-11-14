<script setup lang="ts">
// Getting a vote, as one obvious path. Three steps on a rail — your Nexow account,
// a Solana wallet, your votes — and ONE primary button that always does the next
// thing: sign in, join (connect + sign + mint in a single tap), install Phantom, or
// finish a phone's trip to the Phantom app. Once you're in, the card shrinks to a
// strip that says what you hold and points at the ballots still waiting for you.
//
// Joining costs nothing: it is a signature, not a transaction, and Nexow pays for
// every member vote. The card says so before anyone touches a wallet, along with the
// one thing joining makes public — votes are on Solana, tied to the wallet.
import { notify } from '~/utils/notify'
import { shortAddress } from '~/marketplace/usdc'
import { DAO_MIN_ACCOUNT_AGE_DAYS, DAO_WEIGHT_BY_LEVEL } from '~/dao/weight'
import { REPUTATION_LEVELS } from '~/utils/reputation'

const emit = defineEmits<{ vote: [] }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const wallet = useSolanaWallet()
const picker = useWalletPicker()
/** The wallet picked (Solflare, Phantom, MetaMask…), if any. */
const pickedWallet = computed(() => picker.active.value)
const joinLabel = computed(() => (pickedWallet.value ? t('dao.onboard.joinWith', { wallet: pickedWallet.value.name }) : t('dao.onboard.join')))
const { openAuth } = useAuthModal()

const m = computed(() => dao.membership.value)
const isDevnet = computed(() => dao.config.value?.cluster === 'devnet')
const joining = computed(() => dao.busy.value === 'join')

onMounted(() => { void wallet.restore() })

// --- the rail ---------------------------------------------------------------------
type StepId = 'account' | 'wallet' | 'votes'
const walletDone = computed(() => !!m.value?.linked || !!wallet.address.value || dao.linkPending.value)
const steps = computed(() => {
  const signedIn = auth.isAuthenticated.value
  const linked = !!m.value?.linked
  const current: StepId = !signedIn ? 'account' : !walletDone.value ? 'wallet' : 'votes'
  return ([
    { id: 'account', icon: 'i-lucide-user-round', done: signedIn },
    { id: 'wallet', icon: 'i-lucide-wallet', done: walletDone.value },
    { id: 'votes', icon: 'i-lucide-vote', done: linked }
  ] as const).map(s => ({ ...s, current: !linked && s.id === current, label: t(`dao.onboard.steps.${s.id}`) }))
})

// --- what your reputation is worth --------------------------------------------------
const weight = computed(() => (m.value?.linked ? m.value.mintedWeight : m.value?.targetWeight) ?? 0)
const weightShown = useCountUp(weight)
const mintedShown = useCountUp(computed(() => m.value?.mintedWeight ?? 0))

// The moment you're in: a burst on the member strip — only on a real join in this
// session (false → true), never on a page that loads already joined.
const celebrate = ref(0)
watch(() => m.value?.linked, (now, before) => {
  if (now && before === false) celebrate.value++
})
const nextLevel = computed(() => {
  const points = m.value?.points ?? 0
  const next = REPUTATION_LEVELS.find(l => l.min > points)
  if (!next) return null
  const prev = [...REPUTATION_LEVELS].reverse().find(l => l.min <= points) ?? REPUTATION_LEVELS[0]!
  const span = next.min - prev.min
  return {
    id: next.id,
    votes: DAO_WEIGHT_BY_LEVEL[next.id],
    missing: next.min - points,
    progress: span > 0 ? Math.min(1, Math.max(0, (points - prev.min) / span)) : 0
  }
})
const reasonText = computed(() => {
  const r = m.value?.reason
  if (r === 'too_new') {
    return m.value?.eligibleAt
      ? t('community.dao.join.tooNewUntil', { date: new Date(m.value.eligibleAt).toLocaleDateString() })
      : t('community.dao.join.tooNew', { n: DAO_MIN_ACCOUNT_AGE_DAYS })
  }
  if (r === 'bronze') return t('dao.onboard.bronze')
  return ''
})
const levelName = (id: string) => t(`account.reputation.level.${id}`, id)

// --- the one button --------------------------------------------------------------
const stepLabel = computed(() => {
  switch (dao.joinStep.value) {
    case 'connect': return t('dao.onboard.busy.connect')
    case 'sign': return t('dao.onboard.busy.sign')
    case 'mint': return t('dao.onboard.busy.mint')
    default: return ''
  }
})

function fail(code: string | null) {
  if (!code || code === 'rejected') return
  notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
}

const joinFeedback = useJoinFeedback()

async function join() {
  const code = await dao.join()
  if (code) return joinFeedback(code)
  if (dao.membership.value?.linked) {
    notify({ level: 'success', title: t('dao.onboard.joined', { n: dao.membership.value.mintedWeight }) })
  }
}

async function sync() {
  fail(await dao.syncPower())
}

function reloadForWallet() {
  if (import.meta.client) window.location.reload()
}

// --- once you're in ----------------------------------------------------------------
const waiting = computed(() => dao.live.value.filter(p => p.state === 'voting' && !p.myChoice && p.governance === 'treasury').length)
const pendingWeight = computed(() => (m.value?.linked && m.value.targetWeight !== m.value.mintedWeight ? m.value.targetWeight : null))
</script>

<template>
  <!-- Member: a strip, not a card — the ballots are the point now. -->
  <section
    v-if="m?.linked"
    class="dao-member mx-3 flex items-center gap-2.5 rounded-xl px-3 py-2"
    data-testid="dao-member"
  >
    <span class="dao-member__votes relative flex size-9 shrink-0 flex-col items-center justify-center rounded-lg leading-none text-primary">
      <CommunityDaoBurst :trigger="celebrate" />
      <span class="text-[15px] font-bold tabular-nums">{{ Math.round(mintedShown ?? 0) }}</span>
      <span class="text-[8px] font-semibold uppercase tracking-wider">{{ t('dao.onboard.votesShort') }}</span>
    </span>
    <div class="min-w-0 flex-1">
      <p class="flex items-center gap-1.5 truncate text-[12px] font-semibold text-highlighted">
        {{ t('dao.onboard.memberTitle') }}
        <UBadge v-if="m.isCouncil" color="warning" variant="subtle" size="sm">{{ t('community.dao.join.council') }}</UBadge>
      </p>
      <p class="flex items-center gap-1 truncate text-[11px] text-muted">
        <img v-if="pickedWallet" :src="pickedWallet.icon" alt="" class="size-3 shrink-0 rounded-sm">
        <UiPhantomMark v-else class="size-3 shrink-0" />
        <span class="tabular-nums">{{ shortAddress(m.wallet ?? '', 4, 4) }}</span>
        <span class="text-dimmed">· {{ levelName(m.level) }}</span>
      </p>
    </div>
    <UButton
      v-if="pendingWeight !== null"
      size="xs"
      variant="soft"
      icon="i-lucide-refresh-cw"
      :loading="dao.busy.value === 'sync'"
      :label="t('dao.onboard.update', { n: pendingWeight })"
      @click="sync"
    />
    <UButton
      v-else-if="waiting"
      size="xs"
      icon="i-lucide-arrow-down"
      :label="t('dao.onboard.waiting', { n: waiting }, waiting)"
      @click="emit('vote')"
    />
  </section>

  <!-- Everyone else: the path to a vote. -->
  <section v-else class="dao-onboard dao-onboard--glow relative mx-3 rounded-2xl p-3" data-testid="dao-onboard">
    <span class="dao-onboard__comet" aria-hidden="true"><span class="dao-onboard__comet-light" /></span>
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <p class="text-[13px] font-semibold text-highlighted">{{ t('dao.onboard.title') }}</p>
        <p class="mt-0.5 text-[11.5px] leading-snug text-muted">{{ t('dao.onboard.subtitle') }}</p>
      </div>
      <span class="dao-onboard__free shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold">{{ t('dao.onboard.free') }}</span>
    </div>

    <!-- The rail -->
    <ol class="mt-3 flex items-center gap-1" :aria-label="t('dao.onboard.stepsLabel')">
      <template v-for="(s, i) in steps" :key="s.id">
        <li class="flex min-w-0 flex-1 items-center gap-1.5" :aria-current="s.current ? 'step' : undefined">
          <span
            class="dao-step flex size-6 shrink-0 items-center justify-center rounded-full"
            :class="s.done ? 'dao-step--done' : s.current ? 'dao-step--current' : 'dao-step--todo'"
          >
            <UIcon :name="s.done ? 'i-lucide-check' : s.icon" class="size-3.5" />
          </span>
          <span class="truncate text-[11px] font-medium" :class="s.done || s.current ? 'text-highlighted' : 'text-dimmed'">{{ s.label }}</span>
        </li>
        <li v-if="i < steps.length - 1" class="dao-step__bar relative h-0.5 w-4 shrink-0 overflow-hidden rounded-full" :class="s.done ? 'dao-step__bar--done' : ''" aria-hidden="true" />
      </template>
    </ol>

    <!-- What you'd hold -->
    <div v-if="auth.isAuthenticated.value && m" class="dao-onboard__power mt-3 flex items-center gap-3 rounded-xl px-3 py-2.5">
      <div class="text-center">
        <p class="dao-onboard__weight text-[28px] font-bold tabular-nums leading-none text-highlighted" data-testid="dao-weight">{{ Math.round(weightShown ?? 0) }}</p>
        <p class="mt-0.5 text-[10px] text-dimmed">{{ t('dao.onboard.votesLabel', weight) }}</p>
      </div>
      <div class="min-w-0 flex-1">
        <p class="truncate text-[11.5px] text-muted">
          {{ t('dao.onboard.from', { level: levelName(m.level), points: m.points.toLocaleString() }) }}
        </p>
        <template v-if="nextLevel">
          <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-elevated">
            <div class="dao-onboard__progress h-full rounded-full" :style="{ width: `${Math.round(nextLevel.progress * 100)}%` }" />
          </div>
          <p class="mt-1 truncate text-[10.5px] text-dimmed">
            {{ t('dao.onboard.next', { points: nextLevel.missing.toLocaleString(), level: levelName(nextLevel.id), n: nextLevel.votes }) }}
          </p>
        </template>
        <p v-if="reasonText" class="mt-1 text-[10.5px] leading-snug text-warning">{{ reasonText }}</p>
      </div>
    </div>

    <!-- The one button -->
    <div class="mt-3 flex flex-col gap-1.5">
      <template v-if="!auth.isAuthenticated.value">
        <UButton block size="lg" class="dao-cta" icon="i-lucide-log-in" :label="t('dao.onboard.signIn')" @click="openAuth('email')" />
      </template>
      <div v-else-if="!m" class="flex justify-center py-1.5">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
      </div>
      <template v-else-if="dao.linkPending.value">
        <UButton block size="lg" class="dao-cta" icon="i-lucide-pen-line" :loading="joining" :label="t('dao.onboard.finishSign')" @click="join" />
        <p class="text-center text-[10.5px] text-dimmed">{{ t('dao.onboard.finishSignHint') }}</p>
      </template>
      <template v-else-if="wallet.installed.value">
        <UButton block size="lg" class="dao-cta" icon="i-lucide-wallet" :loading="joining" :label="joining && stepLabel ? stepLabel : joinLabel" data-testid="dao-join" @click="join" />
        <!-- The wallets this browser has, so it's clear which ones work. -->
        <p v-if="picker.wallets.value.length" class="flex items-center justify-center gap-1.5 text-[10.5px] text-dimmed" data-testid="dao-wallets">
          <span>{{ t('dao.onboard.worksWith') }}</span>
          <img v-for="w in picker.wallets.value.slice(0, 5)" :key="w.name" :src="w.icon" :alt="w.name" :title="w.name" class="size-4 rounded">
        </p>
      </template>
      <template v-else-if="wallet.canLink.value">
        <UButton block size="lg" class="dao-cta" icon="i-lucide-smartphone" :loading="joining" :label="t('dao.onboard.joinApp')" data-testid="dao-join" @click="join" />
        <UButton block variant="ghost" color="neutral" size="xs" icon="i-lucide-external-link" :label="t('dao.onboard.openInPhantom')" @click="wallet.openInPhantom()" />
      </template>
      <template v-else>
        <!-- The picker lists Solflare, Phantom and MetaMask with their install links. -->
        <UButton block size="lg" class="dao-cta" icon="i-lucide-wallet" :label="t('dao.onboard.install')" data-testid="dao-get-wallet" @click="picker.pick()" />
        <UButton block variant="ghost" color="neutral" size="xs" icon="i-lucide-rotate-cw" :label="t('dao.onboard.installed')" @click="reloadForWallet" />
      </template>
    </div>

    <!-- The fine print, said up front -->
    <ul v-if="auth.isAuthenticated.value" class="mt-2.5 flex flex-col gap-1 text-[10.5px] leading-snug text-dimmed">
      <li class="flex items-start gap-1.5">
        <UIcon name="i-lucide-sparkles" class="mt-px size-3 shrink-0 text-primary/70" />
        {{ t('dao.onboard.sponsored') }}
      </li>
      <li class="flex items-start gap-1.5">
        <UIcon name="i-lucide-eye" class="mt-px size-3 shrink-0" />
        {{ t('community.dao.join.publicNotice') }}
      </li>
      <li v-if="isDevnet" class="flex items-start gap-1.5 text-warning" data-testid="dao-devnet-hint">
        <UIcon name="i-lucide-flask-conical" class="mt-px size-3 shrink-0" />
        {{ t('dao.onboard.devnetHint') }}
      </li>
    </ul>
  </section>
</template>

<style scoped>
.dao-onboard {
  background:
    radial-gradient(120% 80% at 0% 0%, color-mix(in oklch, var(--ui-primary) 10%, transparent), transparent 60%),
    color-mix(in oklch, var(--ui-bg-elevated) 45%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 22%, var(--ui-border));
}

.dao-onboard__free {
  color: var(--ui-success);
  background: color-mix(in oklch, var(--ui-success) 13%, transparent);
}

.dao-onboard__power {
  background: color-mix(in oklch, var(--ui-bg) 70%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-onboard__progress {
  background: linear-gradient(90deg, color-mix(in oklch, var(--ui-primary) 55%, transparent), var(--ui-primary));
  transition: width 0.6s cubic-bezier(0.22, 1, 0.36, 1);
}

.dao-step {
  transition: background-color 0.25s ease, color 0.25s ease, box-shadow 0.25s ease;
}

.dao-step--done {
  color: var(--ui-bg);
  background: var(--ui-primary);
}

.dao-step--current {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  box-shadow: 0 0 0 1.5px var(--ui-primary);
}

.dao-step--todo {
  color: var(--ui-text-dimmed);
  box-shadow: inset 0 0 0 1px var(--ui-border-accented);
}

.dao-step__bar {
  background: var(--ui-border-accented);
}

.dao-step__bar::after {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--ui-primary);
  transform: scaleX(0);
  transform-origin: left;
  transition: transform 0.5s cubic-bezier(0.22, 1, 0.36, 1);
}

.dao-step__bar--done::after {
  transform: scaleX(1);
}

.dao-step--current {
  animation: dao-step-breathe 2.4s ease-in-out infinite;
  animation-play-state: paused;
}

/* The next thing to do, outlined by a slow comet of light. The light is a STATIC conic
   gradient on a square wider than the card that rotates — `rotate` runs on the compositor,
   where animating a registered angle that the gradient reads would restyle and repaint on
   the main thread every frame (test/perf/animationContract) — seen through a 1.5px ring. */
.dao-onboard__comet {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: inherit;
  padding: 1.5px;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  pointer-events: none;
}

.dao-onboard__comet-light {
  position: absolute;
  left: 50%;
  top: 50%;
  width: max(220%, 260px);
  aspect-ratio: 1;
  translate: -50% -50%;
  background: conic-gradient(from 0deg, transparent 0deg, transparent 230deg, color-mix(in oklch, var(--ui-primary) 85%, white) 310deg, transparent 360deg);
  animation: dao-comet 5s linear infinite;
  animation-play-state: paused;
}

.dao-onboard__weight {
  font-family: var(--nexow-font-display, inherit);
  letter-spacing: -0.02em;
}

.dao-cta {
  box-shadow: 0 10px 24px -12px color-mix(in oklch, var(--ui-primary) 75%, transparent);
}

:global(.dao-visible) .dao-onboard__comet-light,
:global(.dao-visible) .dao-step--current {
  animation-play-state: running;
}

@keyframes dao-comet { to { rotate: 360deg; } }
@keyframes dao-step-breathe { 50% { box-shadow: 0 0 0 4px color-mix(in oklch, var(--ui-primary) 18%, transparent); } }

@media (prefers-reduced-motion: reduce) {
  .dao-onboard__comet-light,
  .dao-step--current { animation: none; }
  .dao-step__bar::after { transition: none; }
}

.dao-member {
  background: linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 12%, var(--ui-bg)), color-mix(in oklch, var(--ui-bg-elevated) 50%, transparent));
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 25%, transparent);
}

.dao-member__votes {
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
}
</style>
