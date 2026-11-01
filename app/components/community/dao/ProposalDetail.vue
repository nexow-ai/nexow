<script setup lang="ts">
// One proposal, in a modal: what it asks for, the live tally, the voting and veto
// windows, the buttons that apply to YOU (approve/deny, a council veto, a council
// payout vote), the on-chain proof (proposal account, transactions, the committed
// content hash), the bounty lifecycle, and the discussion thread.
import { explorerAddressUrl, explorerTxUrl, formatUsdc, shortAddress } from '~/marketplace/usdc'
import { daoStateColor, daoTimeLeft } from '~/dao/display'
import { vetoWindowOpen } from '~/dao/states'
import { notify } from '~/utils/notify'

const proposalId = defineModel<string | null>('proposalId', { default: null })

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
const total = computed(() => (p.value ? p.value.yesWeight + p.value.noWeight : 0))
const approvePct = computed(() => (total.value && p.value ? Math.round((p.value.yesWeight / total.value) * 100) : 0))
const denyPct = computed(() => (total.value ? 100 - approvePct.value : 0))
const councilOnly = computed(() => p.value?.governance === 'bounty')

const myVote = computed(() => detail.value?.myVote ?? null)
const canVote = computed(() =>
  !!p.value && p.value.state === 'voting' && !myVote.value
  && (councilOnly.value ? !!member.value?.isCouncil : (member.value?.mintedWeight ?? 0) > 0)
)
const canVeto = computed(() =>
  !!p.value && !councilOnly.value && !!member.value?.isCouncil && !myVote.value
  && vetoWindowOpen(p.value.state, p.value.cooloffEndsAt)
)
const voteHint = computed(() => {
  if (!p.value || myVote.value) return ''
  if (p.value.state === 'cooloff') return t('community.dao.detail.cooloffHint')
  if (p.value.state !== 'voting') return ''
  if (!auth.isAuthenticated.value) return t('community.dao.detail.signInToVote')
  if (!member.value?.linked) return t('community.dao.detail.joinToVote')
  if (councilOnly.value && !member.value.isCouncil) return t('community.dao.detail.councilOnly')
  if (!councilOnly.value && !member.value.mintedWeight) return t('community.dao.detail.noWeight')
  return ''
})

const deadline = computed(() => {
  if (!p.value) return null
  if (p.value.state === 'voting' && p.value.votingEndsAt) return t('community.dao.detail.votingEnds', { left: daoTimeLeft(p.value.votingEndsAt, t) })
  if (p.value.state === 'cooloff' && p.value.cooloffEndsAt) return t('community.dao.detail.cooloffEnds', { left: daoTimeLeft(p.value.cooloffEndsAt, t) })
  return null
})

const txLinks = computed(() => Object.entries(p.value?.txSignatures ?? {}).filter(([, sig]) => typeof sig === 'string'))

async function cast(choice: 'approve' | 'deny' | 'veto') {
  if (!auth.isAuthenticated.value) return openAuth('email')
  const code = await vote(choice)
  if (!code) {
    notify({ level: 'success', title: t(`community.dao.detail.voted.${choice}`) })
    void dao.loadProposals()
    return
  }
  if (code === 'rejected') return
  notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
}
</script>

<template>
  <UiModal v-model:open="open" :title="p?.title ?? t('community.dao.detail.loading')" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div v-if="loading && !p" class="flex justify-center py-10">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-dimmed" />
      </div>
      <p v-else-if="error && !p" class="py-6 text-center text-sm text-muted">{{ t(`community.dao.errors.${error}`, t('community.dao.errors.unknown')) }}</p>

      <div v-else-if="p && payload" class="flex flex-col gap-4">
        <!-- Meta -->
        <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
          <UBadge :color="daoStateColor(p.state)" variant="subtle" size="sm">{{ t(`community.dao.states.${p.state}`) }}</UBadge>
          <span class="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">{{ t(`community.dao.kinds.${p.kind}`) }}</span>
          <span v-if="p.authorUsername">{{ t('community.dao.detail.by', { name: `@${p.authorUsername}` }) }}</span>
          <span class="text-dimmed">· {{ new Date(p.createdAt).toLocaleDateString() }}</span>
          <UButton class="ml-auto" size="xs" variant="ghost" color="neutral" icon="i-lucide-refresh-cw" :aria-label="t('community.dao.detail.refresh')" @click="refresh" />
        </div>

        <div v-if="p.state === 'tampered'" class="flex items-start gap-2 rounded-lg border border-error/40 bg-error/10 p-2.5 text-[12px] text-error">
          <UIcon name="i-lucide-shield-alert" class="mt-0.5 size-4 shrink-0" />
          <p>{{ t('community.dao.detail.tampered', { reason: p.tamperedReason ?? '' }) }}</p>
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
          <div class="flex h-2 overflow-hidden rounded-full bg-elevated">
            <div class="h-full bg-primary/80" :style="{ width: `${approvePct}%` }" />
            <div class="h-full bg-error/60" :style="{ width: `${denyPct}%` }" />
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums text-muted">
            <span class="text-primary">{{ t('community.dao.detail.approve', { n: p.yesWeight }) }}</span>
            <span class="text-error">{{ t('community.dao.detail.deny', { n: p.noWeight }) }}</span>
            <span v-if="p.vetoWeight">{{ t('community.dao.detail.vetoes', { n: p.vetoWeight }) }}</span>
            <span>{{ t('community.dao.card.votes', { n: p.voterCount }) }}</span>
          </div>
          <p v-if="deadline" class="text-[11px] text-dimmed">{{ deadline }}</p>
        </div>

        <!-- Your vote -->
        <div class="flex flex-col gap-2">
          <p v-if="myVote" class="flex items-center gap-1.5 text-[12px] text-muted">
            <UIcon name="i-lucide-check-circle-2" class="size-4 text-success" />
            {{ t(`community.dao.detail.youVoted.${myVote.choice}`, { n: myVote.weight }) }}
          </p>
          <p v-else-if="voteHint" class="text-[11px] text-dimmed">{{ voteHint }}</p>
          <div v-if="canVote || canVeto" class="flex flex-wrap gap-2">
            <template v-if="canVote">
              <UButton
                size="sm"
                icon="i-lucide-thumbs-up"
                :loading="voting === 'approve'"
                :disabled="!!voting || !wallet.installed.value"
                :label="t('community.dao.detail.approveCta')"
                @click="cast('approve')"
              />
              <UButton
                size="sm"
                color="neutral"
                variant="soft"
                icon="i-lucide-thumbs-down"
                :loading="voting === 'deny'"
                :disabled="!!voting || !wallet.installed.value"
                :label="t('community.dao.detail.denyCta')"
                @click="cast('deny')"
              />
            </template>
            <UButton
              v-if="canVeto"
              size="sm"
              color="error"
              variant="soft"
              icon="i-lucide-shield-x"
              :loading="voting === 'veto'"
              :disabled="!!voting || !wallet.installed.value"
              :label="t('community.dao.detail.vetoCta')"
              @click="cast('veto')"
            />
          </div>
          <p v-if="canVote && !councilOnly" class="text-[10px] text-dimmed">{{ t('community.dao.detail.sponsored') }}</p>
          <p v-if="(canVote || canVeto) && !wallet.installed.value" class="text-[10px] text-warning">{{ t('community.dao.treasury.needsPhantom') }}</p>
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
