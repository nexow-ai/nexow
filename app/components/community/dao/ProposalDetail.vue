<script setup lang="ts">
// One proposal, in a modal: where it is in its life (a timeline and a live clock),
// what it asks for, the live tally and who cast it, the buttons that apply to YOU
// (approve/deny, a council veto, a council payout vote) — and if you can't vote yet
// only because you haven't joined, the join itself, right here — then the on-chain
// proof (proposal account, transactions, the committed content hash), the bounty
// lifecycle, and the discussion thread.
import { explorerAddressUrl, explorerTxUrl, formatUsdc, shortAddress } from '~/marketplace/usdc'
import { DAO_KIND_STYLE, daoCountdown, daoElapsed, daoStateColor } from '~/dao/display'
import { vetoWindowOpen } from '~/dao/states'
import { momentum, votesToPass } from '~/dao/charts'
import { notify } from '~/utils/notify'

const proposalId = defineModel<string | null>('proposalId', { default: null })
const props = defineProps<{ now: number }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const wallet = useSolanaWallet()
const { openAuth } = useAuthModal()

const idRef = computed(() => proposalId.value)
const { detail, loading, error, voting, refresh, vote } = useDaoProposal(idRef)

const open = computed({
  get: () => !!proposalId.value,
  set: (v: boolean) => { if (!v) proposalId.value = null }
})

const p = computed(() => detail.value?.proposal ?? null)
const payload = computed(() => p.value?.payload ?? null)
const cluster = computed(() => dao.config.value?.cluster ?? 'mainnet-beta')
const member = computed(() => dao.membership.value)
const kind = computed(() => DAO_KIND_STYLE[p.value?.kind ?? 'roadmap'] ?? DAO_KIND_STYLE.roadmap!)
const total = computed(() => (p.value ? p.value.yesWeight + p.value.noWeight : 0))
const approvePct = computed(() => (total.value && p.value ? Math.round((p.value.yesWeight / total.value) * 100) : 0))
const denyPct = computed(() => (total.value ? 100 - approvePct.value : 0))
const councilOnly = computed(() => p.value?.governance === 'bounty')
// Wallets that can sign in place: an injected provider, or (members' sponsored
// votes only) the Phantom app over a deep link.
const canSign = computed(() => wallet.installed.value || (wallet.canLink.value && !councilOnly.value))

const myVote = computed(() => detail.value?.myVote ?? null)
const canVote = computed(() =>
  !!p.value && p.value.state === 'voting' && !myVote.value
  && (councilOnly.value ? !!member.value?.isCouncil : (member.value?.mintedWeight ?? 0) > 0)
)
const canVeto = computed(() =>
  !!p.value && !councilOnly.value && !!member.value?.isCouncil && !myVote.value
  && vetoWindowOpen(p.value.state, p.value.cooloffEndsAt)
)
/** Not a member yet, on a ballot members can vote on: offer the join in place. */
const offerJoin = computed(() =>
  !!p.value && p.value.state === 'voting' && !councilOnly.value && !myVote.value && !member.value?.linked
)
const voteHint = computed(() => {
  if (!p.value || myVote.value || offerJoin.value) return ''
  if (p.value.state === 'cooloff') return t('community.dao.detail.cooloffHint')
  if (p.value.state !== 'voting') return ''
  if (councilOnly.value && !member.value?.isCouncil) return t('community.dao.detail.councilOnly')
  if (!councilOnly.value && !member.value?.mintedWeight) return t('community.dao.detail.noWeight')
  return ''
})

// --- time ---------------------------------------------------------------------------
const clock = computed(() => {
  if (!p.value) return null
  if (p.value.state === 'voting') return daoCountdown(p.value.votingEndsAt, props.now)
  if (p.value.state === 'cooloff') return daoCountdown(p.value.cooloffEndsAt, props.now)
  return null
})
const elapsed = computed(() => {
  if (!p.value) return 0
  if (p.value.state === 'voting') return daoElapsed(p.value.votingAt, p.value.votingEndsAt, props.now)
  if (p.value.state === 'cooloff') return daoElapsed(p.value.votingEndsAt, p.value.cooloffEndsAt, props.now)
  return 0
})

type Phase = 'proposed' | 'voting' | 'cooloff' | 'outcome'
const phaseIndex = computed(() => {
  switch (p.value?.state) {
    case 'draft':
    case 'submitting': return 0
    case 'voting': return 1
    case 'cooloff': return 2
    default: return 3
  }
})
const outcomeGood = computed(() => ['succeeded', 'executing', 'completed'].includes(p.value?.state ?? ''))
const timeline = computed(() => {
  const phases: Phase[] = councilOnly.value ? ['proposed', 'voting', 'outcome'] : ['proposed', 'voting', 'cooloff', 'outcome']
  const order: Record<Phase, number> = { proposed: 0, voting: 1, cooloff: 2, outcome: 3 }
  return phases.map((id) => {
    const at = order[id]
    const state = at < phaseIndex.value ? 'done' : at === phaseIndex.value ? 'current' : 'todo'
    const label = id === 'outcome' && phaseIndex.value === 3 && p.value
      ? t(`community.dao.states.${p.value.state}`)
      : t(`dao.detail.phases.${id}`)
    return { id, state, label }
  })
})

// --- momentum + turnout -----------------------------------------------------------
const voteWindow = computed(() => {
  const start = Date.parse(p.value?.votingAt ?? '')
  const end = Date.parse(p.value?.votingEndsAt ?? '')
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null
})
const momentumPoints = computed(() => (voteWindow.value
  ? momentum((detail.value?.votes ?? []).map(v => ({ createdAt: v.createdAt, choice: v.choice, weight: v.weight })), voteWindow.value.start, voteWindow.value.end)
  : []))
const totalWeight = computed(() => dao.overview.value?.totalWeight ?? 0)
// The threshold is the community governance's; council ballots (bounty payouts) don't use it.
const toPass = computed(() => (councilOnly.value ? null : votesToPass(dao.config.value?.approvePct, totalWeight.value)))
const turnout = computed(() => (totalWeight.value ? Math.min(100, Math.round((total.value / totalWeight.value) * 100)) : null))
const momentumLabels = computed(() => ({
  yes: t('dao.detail.choice.approve'),
  no: t('dao.detail.choice.deny'),
  pass: t('dao.detail.toPass', { n: toPass.value ?? 0 }),
  now: t('dao.detail.now')
}))

// --- voters -------------------------------------------------------------------------
const votes = computed(() => detail.value?.votes ?? [])
const shownVotes = computed(() => votes.value.slice(0, 8))

/** Circumference of the countdown ring (r = 28). */
const RING = 2 * Math.PI * 28
const endsAt = computed(() => {
  const iso = p.value?.state === 'cooloff' ? p.value.cooloffEndsAt : p.value?.votingEndsAt
  return iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
})
const celebrate = ref(0)

const txLinks = computed(() => Object.entries(p.value?.txSignatures ?? {}).filter(([, sig]) => typeof sig === 'string'))

async function cast(choice: 'approve' | 'deny' | 'veto') {
  if (!auth.isAuthenticated.value) return openAuth('email')
  const code = await vote(choice)
  if (code === 'away') return
  if (!code) {
    celebrate.value++
    notify({ level: 'success', title: t(`community.dao.detail.voted.${choice}`) })
    void dao.loadProposals()
    return
  }
  if (code === 'rejected') return
  notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
}

async function joinHere() {
  if (!auth.isAuthenticated.value) return openAuth('email')
  const code = await dao.join()
  if (code && code !== 'rejected') notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
  else if (dao.membership.value?.linked) notify({ level: 'success', title: t('dao.onboard.joined', { n: dao.membership.value.mintedWeight }) })
}
</script>

<template>
  <UiModal v-model:open="open" :title="p?.title ?? t('community.dao.detail.loading')" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div v-if="loading && !p" class="flex justify-center py-10">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-dimmed" />
      </div>
      <p v-else-if="error && !p" class="py-6 text-center text-sm text-muted">{{ t(`community.dao.errors.${error}`, t('community.dao.errors.unknown')) }}</p>

      <div v-else-if="p && payload" class="flex flex-col gap-4" :class="`dao-tone--${kind.tone}`">
        <!-- Meta -->
        <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
          <span class="dao-detail__kind inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold">
            <UIcon :name="kind.icon" class="size-3" />
            {{ t(`community.dao.kinds.${p.kind}`) }}
          </span>
          <UBadge :color="daoStateColor(p.state)" variant="subtle" size="sm">{{ t(`community.dao.states.${p.state}`) }}</UBadge>
          <span v-if="p.authorUsername">{{ t('community.dao.detail.by', { name: `@${p.authorUsername}` }) }}</span>
          <span class="text-dimmed">· {{ new Date(p.createdAt).toLocaleDateString() }}</span>
          <UButton class="ml-auto" size="xs" variant="ghost" color="neutral" icon="i-lucide-refresh-cw" :aria-label="t('community.dao.detail.refresh')" @click="refresh" />
        </div>

        <div v-if="p.state === 'tampered'" class="flex items-start gap-2 rounded-lg border border-error/40 bg-error/10 p-2.5 text-[12px] text-error">
          <UIcon name="i-lucide-shield-alert" class="mt-0.5 size-4 shrink-0" />
          <p>{{ t('community.dao.detail.tampered', { reason: p.tamperedReason ?? '' }) }}</p>
        </div>

        <!-- Where it is in its life -->
        <div class="dao-detail__life rounded-xl p-3">
          <ol class="@container/detail flex items-start gap-1" data-testid="dao-timeline">
            <template v-for="(ph, i) in timeline" :key="ph.id">
              <li class="flex min-w-0 flex-1 flex-col items-center gap-1 text-center">
                <span
                  class="flex size-6 items-center justify-center rounded-full"
                  :class="{
                    'dao-ph--done': ph.state === 'done',
                    'dao-ph--current': ph.state === 'current',
                    'dao-ph--todo': ph.state === 'todo',
                    'dao-ph--bad': ph.id === 'outcome' && ph.state === 'current' && !outcomeGood
                  }"
                >
                  <UIcon
                    :name="ph.state === 'done' ? 'i-lucide-check' : ph.id === 'outcome' ? (phaseIndex === 3 ? (outcomeGood ? 'i-lucide-flag' : 'i-lucide-x') : 'i-lucide-flag') : ph.id === 'cooloff' ? 'i-lucide-shield' : ph.id === 'voting' ? 'i-lucide-vote' : 'i-lucide-pen-line'"
                    class="size-3.5"
                  />
                </span>
                <span class="w-full text-[10px] font-medium leading-tight break-words" :class="ph.state === 'todo' ? 'text-dimmed' : 'text-highlighted'">{{ ph.label }}</span>
              </li>
              <!-- Fixed, short connectors: on a phone the labels need the width more than the lines do. -->
              <li v-if="i < timeline.length - 1" class="mt-3 h-px w-3 shrink-0 @sm/detail:w-8" :class="ph.state === 'done' ? 'bg-primary' : 'bg-accented'" aria-hidden="true" />
            </template>
          </ol>
          <!-- The time left, as a ring that empties. -->
          <div v-if="clock" class="mt-3 flex items-center gap-3">
            <div class="relative size-16 shrink-0">
              <svg viewBox="0 0 64 64" class="size-full -rotate-90" aria-hidden="true">
                <circle cx="32" cy="32" r="28" fill="none" stroke-width="5" class="dao-ring__track" />
                <circle
                  cx="32"
                  cy="32"
                  r="28"
                  fill="none"
                  stroke-width="5"
                  stroke-linecap="round"
                  class="dao-ring__left"
                  :class="clock.ms < 60_000 ? 'dao-ring__left--urgent' : ''"
                  :stroke-dasharray="RING"
                  :stroke-dashoffset="RING * elapsed"
                />
              </svg>
              <span
                class="absolute inset-0 flex items-center justify-center text-[13px] font-bold tabular-nums"
                :class="clock.ms < 60_000 ? 'text-error' : 'text-highlighted'"
                data-testid="dao-detail-clock"
              >{{ clock.label }}</span>
            </div>
            <div class="min-w-0">
              <p class="text-[12.5px] font-semibold text-highlighted">{{ p.state === 'cooloff' ? t('dao.detail.vetoCloses') : t('dao.detail.votingCloses') }} {{ clock.label }}</p>
              <p class="text-[11px] text-muted">{{ t('dao.detail.endsAt', { time: endsAt }) }}</p>
            </div>
          </div>
        </div>

        <!-- What it asks for -->
        <div class="rounded-xl border border-default bg-elevated/30 p-3 text-[12px]">
          <template v-if="payload.kind === 'roadmap'">
            <p class="text-muted">{{ t('community.dao.detail.roadmap', { area: t(`community.dao.areas.${payload.area}`) }) }}</p>
          </template>
          <template v-else-if="payload.kind === 'grant'">
            <p class="font-medium text-highlighted">{{ t('community.dao.detail.grantTitle') }}</p>
            <ul class="mt-1 space-y-0.5 text-muted">
              <li v-if="payload.usdcCents">{{ formatUsdc(payload.usdcCents / 100) }} → <a v-if="payload.recipientWallet" :href="explorerAddressUrl(payload.recipientWallet, cluster)" target="_blank" rel="noopener" class="tabular-nums hover:text-highlighted">{{ shortAddress(payload.recipientWallet, 6, 6) }}</a></li>
              <li v-if="payload.credits">{{ t('community.dao.credits', { n: payload.credits.toLocaleString() }) }}</li>
            </ul>
          </template>
          <template v-else-if="payload.kind === 'bounty'">
            <p class="font-medium text-highlighted">{{ t('community.dao.detail.bountyTitle') }}</p>
            <ul class="mt-1 space-y-0.5 text-muted">
              <li v-if="payload.usdcCents">{{ t('community.dao.detail.bountyUsdc', { amount: formatUsdc(payload.usdcCents / 100) }) }}</li>
              <li v-if="payload.credits">{{ t('community.dao.credits', { n: payload.credits.toLocaleString() }) }}</li>
              <li>{{ t('community.dao.detail.deadline', { date: payload.deadline }) }}</li>
            </ul>
          </template>
          <template v-else-if="payload.kind === 'revenue_share'">
            <p class="font-medium text-highlighted">{{ t('community.dao.detail.revenueTitle') }}</p>
            <p v-if="payload.mode === 'dao_fee'" class="mt-1 text-muted">{{ t('community.dao.detail.feeChange', { pct: payload.feeBps / 100 }) }}</p>
            <template v-else>
              <p class="mt-1 text-muted">{{ t('community.dao.detail.rewardRound', { days: payload.windowDays }) }}</p>
              <ul class="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-muted">
                <li v-for="r in payload.recipients" :key="r.userId" class="flex justify-between gap-2">
                  <span class="truncate">@{{ r.username || r.userId.slice(0, 8) }}</span>
                  <span class="tabular-nums text-highlighted">{{ r.credits.toLocaleString() }}</span>
                </li>
              </ul>
            </template>
          </template>
          <template v-else-if="payload.kind === 'bounty_payout'">
            <p class="font-medium text-highlighted">{{ t('community.dao.detail.payoutTitle') }}</p>
            <ul class="mt-1 space-y-0.5 text-muted">
              <li v-if="payload.usdcCents">{{ formatUsdc(payload.usdcCents / 100) }} → <span class="tabular-nums">{{ shortAddress(payload.claimantWallet, 6, 6) }}</span></li>
              <li v-if="payload.credits">{{ t('community.dao.credits', { n: payload.credits.toLocaleString() }) }}</li>
            </ul>
          </template>
        </div>

        <p v-if="p.body" class="whitespace-pre-wrap text-[13px] leading-relaxed text-default">{{ p.body }}</p>

        <!-- Tally -->
        <div class="flex flex-col gap-1.5">
          <div class="flex items-end justify-between gap-2">
            <div>
              <p class="text-2xl font-bold tabular-nums leading-none text-primary">{{ approvePct }}%</p>
              <p class="mt-0.5 text-[11px] text-muted">{{ t('community.dao.detail.approve', { n: p.yesWeight }) }}</p>
            </div>
            <div class="text-right">
              <p class="text-2xl font-bold tabular-nums leading-none text-error/80">{{ denyPct }}%</p>
              <p class="mt-0.5 text-[11px] text-muted">{{ t('community.dao.detail.deny', { n: p.noWeight }) }}</p>
            </div>
          </div>
          <div class="flex h-2.5 overflow-hidden rounded-full bg-elevated">
            <div class="h-full bg-primary transition-[width] duration-500" :style="{ width: `${approvePct}%` }" />
            <div class="h-full bg-error/60 transition-[width] duration-500" :style="{ width: `${denyPct}%` }" />
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums text-dimmed">
            <span>{{ t('community.dao.card.votes', { n: p.voterCount }) }}</span>
            <span v-if="p.vetoWeight" class="text-error">{{ t('community.dao.detail.vetoes', { n: p.vetoWeight }) }}</span>
          </div>
        </div>

        <!-- How the vote moved, and how much of the DAO has spoken -->
        <div v-if="voteWindow" class="dao-detail__life rounded-xl p-3" data-testid="dao-momentum">
          <p class="mb-1 text-[12px] font-semibold text-highlighted">{{ t('dao.detail.momentum') }}</p>
          <CommunityDaoChartMomentum
            :points="momentumPoints"
            :start="voteWindow.start"
            :end="voteWindow.end"
            :now="now"
            :to-pass="toPass"
            :labels="momentumLabels"
            :title="t('dao.detail.momentum')"
          />
          <div v-if="turnout !== null" class="mt-3">
            <div class="flex items-baseline justify-between gap-2 text-[11px]">
              <span class="font-medium text-muted">{{ t('dao.detail.turnout') }}</span>
              <span class="tabular-nums text-dimmed"><strong class="text-highlighted">{{ turnout }}%</strong> {{ t('dao.detail.turnoutOf', { n: totalWeight.toLocaleString() }) }}</span>
            </div>
            <div class="dao-meter mt-1 h-2 overflow-hidden rounded-full" role="meter" :aria-valuenow="turnout" aria-valuemin="0" aria-valuemax="100" :aria-label="t('dao.detail.turnout')">
              <div class="dao-meter__fill h-full rounded-full" :style="{ width: `${turnout}%` }" />
            </div>
          </div>
        </div>

        <!-- Your vote -->
        <div class="relative flex flex-col gap-2">
          <CommunityDaoBurst :trigger="celebrate" :count="18" />
          <p v-if="myVote" class="flex items-center gap-1.5 rounded-lg bg-primary/8 px-3 py-2 text-[12px] font-medium text-highlighted">
            <UIcon name="i-lucide-check-circle-2" class="size-4 text-primary" />
            {{ t(`community.dao.detail.youVoted.${myVote.choice}`, { n: myVote.weight }) }}
          </p>

          <!-- Not a member yet: join without leaving the ballot. -->
          <div v-else-if="offerJoin" class="dao-detail__join flex flex-col gap-2 rounded-xl p-3" data-testid="dao-detail-join">
            <p class="text-[12px] font-semibold text-highlighted">{{ t('dao.detail.joinTitle') }}</p>
            <p class="text-[11px] leading-snug text-muted">{{ t('dao.detail.joinBody', { n: member?.targetWeight ?? 0 }) }}</p>
            <UButton
              block
              icon="i-lucide-wallet"
              :loading="dao.busy.value === 'join'"
              :label="!auth.isAuthenticated.value ? t('dao.onboard.signIn') : wallet.canLink.value ? t('dao.onboard.joinApp') : t('dao.onboard.join')"
              @click="joinHere"
            />
          </div>

          <p v-else-if="voteHint" class="text-[11px] text-dimmed">{{ voteHint }}</p>

          <div v-if="canVote" class="grid grid-cols-2 gap-2">
            <UButton
              size="lg"
              block
              icon="i-lucide-thumbs-up"
              :loading="voting === 'approve'"
              :disabled="!!voting || !canSign"
              :label="t('community.dao.detail.approveCta')"
              @click="cast('approve')"
            />
            <UButton
              size="lg"
              block
              color="neutral"
              variant="soft"
              icon="i-lucide-thumbs-down"
              :loading="voting === 'deny'"
              :disabled="!!voting || !canSign"
              :label="t('community.dao.detail.denyCta')"
              @click="cast('deny')"
            />
          </div>
          <UButton
            v-if="canVeto"
            block
            color="error"
            variant="soft"
            icon="i-lucide-shield-x"
            :loading="voting === 'veto'"
            :disabled="!!voting || !wallet.installed.value"
            :label="t('community.dao.detail.vetoCta')"
            @click="cast('veto')"
          />
          <p v-if="canVote && !councilOnly" class="flex items-center gap-1.5 text-[10.5px] text-dimmed">
            <UIcon name="i-lucide-sparkles" class="size-3 text-primary/70" />
            {{ t('community.dao.detail.sponsored') }}
          </p>
          <p v-if="(canVote || canVeto) && !canSign" class="text-[10.5px] text-warning">{{ t('community.dao.treasury.needsPhantom') }}</p>
        </div>

        <!-- Who voted -->
        <div v-if="votes.length" class="flex flex-col gap-1">
          <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('dao.detail.voters') }}</p>
          <ul class="flex flex-col">
            <li v-for="v in shownVotes" :key="v.id" class="flex items-center gap-2 rounded-md px-1.5 py-1 text-[12px]">
              <span class="flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold uppercase" :class="v.choice === 'approve' ? 'bg-primary/15 text-primary' : v.choice === 'veto' ? 'bg-error/20 text-error' : 'bg-error/10 text-error/80'">
                {{ (v.username || v.wallet).charAt(0) }}
              </span>
              <span class="min-w-0 flex-1 truncate text-highlighted">{{ v.username ? `@${v.username}` : shortAddress(v.wallet, 4, 4) }}</span>
              <span class="shrink-0 text-[11px]" :class="v.choice === 'approve' ? 'text-primary' : 'text-error/80'">{{ t(`dao.detail.choice.${v.choice}`) }}</span>
              <span class="w-12 shrink-0 text-right text-[11px] tabular-nums text-dimmed">{{ t('dao.detail.weight', { n: v.weight }, v.weight) }}</span>
              <a v-if="v.txSignature" :href="explorerTxUrl(v.txSignature, cluster)" target="_blank" rel="noopener" class="shrink-0 text-dimmed hover:text-highlighted" :aria-label="t('community.dao.detail.viewTx')">
                <UIcon name="i-lucide-external-link" class="size-3" />
              </a>
            </li>
          </ul>
          <p v-if="votes.length > shownVotes.length" class="px-1.5 text-[11px] text-dimmed">{{ t('dao.detail.moreVoters', { n: votes.length - shownVotes.length }) }}</p>
        </div>

        <CommunityDaoBountyPanel v-if="detail?.bounty" :bounty="detail.bounty" :proposal="p" @changed="refresh" @open="proposalId = $event" />

        <!-- On-chain proof -->
        <details class="rounded-lg border border-default px-3 py-2 text-[11px] text-muted">
          <summary class="cursor-pointer select-none font-medium text-highlighted">{{ t('community.dao.detail.onChain') }}</summary>
          <ul class="mt-2 space-y-1">
            <li>
              {{ t('community.dao.detail.proposalAccount') }}
              <a :href="explorerAddressUrl(p.onchainPubkey, cluster)" target="_blank" rel="noopener" class="tabular-nums hover:text-highlighted">{{ shortAddress(p.onchainPubkey, 6, 6) }}</a>
            </li>
            <li v-for="[label, sig] in txLinks" :key="label">
              {{ t(`community.dao.detail.tx.${label.replace(/\d+$/, '')}`, label) }}
              <a :href="explorerTxUrl(sig, cluster)" target="_blank" rel="noopener" class="tabular-nums hover:text-highlighted">{{ shortAddress(sig, 6, 6) }}</a>
            </li>
            <li class="break-all">{{ t('community.dao.detail.hash') }} <span class="tabular-nums text-dimmed">{{ p.payloadHash }}</span></li>
          </ul>
        </details>

        <!-- Discussion -->
        <div v-if="p.postId" class="border-t border-default pt-3">
          <p class="mb-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('community.dao.detail.discussion') }}</p>
          <CommunityComments :post-id="p.postId" />
        </div>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.dao-detail__kind {
  color: var(--dao-tone);
  background: color-mix(in oklch, var(--dao-tone) 14%, transparent);
}

.dao-detail__life {
  background: color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-meter {
  background: color-mix(in oklch, var(--dao-c-accent) 16%, transparent);
}

.dao-meter__fill {
  background: var(--dao-c-accent);
  transition: width 0.6s cubic-bezier(0.22, 1, 0.36, 1);
}

.dao-ring__track {
  stroke: color-mix(in oklch, var(--ui-border-accented) 70%, transparent);
}

.dao-ring__left {
  stroke: var(--dao-tone);
  transition: stroke-dashoffset 1s linear, stroke 0.3s ease;
}

.dao-ring__left--urgent {
  stroke: var(--ui-error);
}

.dao-ph--done {
  color: var(--ui-bg);
  background: var(--ui-primary);
}

.dao-ph--current {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  box-shadow: 0 0 0 1.5px var(--ui-primary);
}

.dao-ph--bad {
  color: var(--ui-error);
  background: color-mix(in oklch, var(--ui-error) 14%, transparent);
  box-shadow: 0 0 0 1.5px var(--ui-error);
}

.dao-ph--todo {
  color: var(--ui-text-dimmed);
  box-shadow: inset 0 0 0 1px var(--ui-border-accented);
}

.dao-detail__join {
  background: color-mix(in oklch, var(--ui-primary) 7%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 28%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .dao-ring__left { transition: none; }
}
</style>
