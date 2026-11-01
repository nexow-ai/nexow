<script setup lang="ts">
// A bounty's lifecycle, shown inside its proposal: funded → open → claimed →
// submitted → paying (council payout vote) → paid. The buttons are the ones that
// apply to the viewer: claim (any member), submit/release (the claimant), draft the
// payout (council).
import type { DaoBountyView, DaoBuiltProposal, DaoProposalView } from '~/dao/types'
import { daoErrorCode, daoFetch } from '~/composables/dao/useDao'
import { submitDaoDraft } from '~/composables/dao/useDaoProposal'
import { formatUsdc } from '~/marketplace/usdc'
import { notify } from '~/utils/notify'

const props = defineProps<{ bounty: DaoBountyView; proposal: DaoProposalView }>()
const emit = defineEmits<{ changed: []; open: [id: string] }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()

const busy = ref<'claim' | 'release' | 'submit' | 'payout' | null>(null)
const url = ref('')
const note = ref('')

const isPayout = computed(() => props.proposal.kind === 'bounty_payout')
const mine = computed(() => !!auth.userId.value && props.bounty.claimantId === auth.userId.value)
const member = computed(() => dao.membership.value)

async function run(kind: NonNullable<typeof busy.value>, fn: () => Promise<unknown>, success: string) {
  busy.value = kind
  try {
    await fn()
    notify({ level: 'success', title: success })
    emit('changed')
  } catch (err) {
    const code = daoErrorCode(err)
    if (code !== 'rejected') notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
  } finally {
    busy.value = null
  }
}

const claim = () => run('claim', () => daoFetch(`/api/dao/bounties/${props.bounty.id}/claim`, { method: 'POST' }), t('community.dao.bounty.claimed'))
const release = () => run('release', () => daoFetch(`/api/dao/bounties/${props.bounty.id}/claim`, { method: 'POST', body: { release: true } }), t('community.dao.bounty.released'))
const submit = () => run('submit', () => daoFetch(`/api/dao/bounties/${props.bounty.id}/submit`, {
  method: 'POST',
  body: { url: url.value.trim() || undefined, note: note.value.trim() || undefined }
}), t('community.dao.bounty.submitted'))
const payout = () => run('payout', async () => {
  const built = await daoFetch<DaoBuiltProposal>(`/api/dao/bounties/${props.bounty.id}/payout`, { method: 'POST' })
  await submitDaoDraft(built)
  emit('open', built.proposalId)
}, t('community.dao.bounty.payoutDrafted'))
</script>

<template>
  <div class="rounded-xl border border-default bg-elevated/30 p-3 text-[12px]">
    <div class="flex items-center justify-between gap-2">
      <p class="font-medium text-highlighted">{{ t('community.dao.bounty.title') }}</p>
      <UBadge size="sm" variant="subtle" color="neutral">{{ t(`community.dao.bounty.status.${bounty.status}`) }}</UBadge>
    </div>
    <p class="mt-1 text-[11px] text-muted">
      <span v-if="bounty.usdcCents">{{ formatUsdc(bounty.usdcCents / 100) }}</span>
      <span v-if="bounty.usdcCents && bounty.credits"> + </span>
      <span v-if="bounty.credits">{{ t('community.dao.credits', { n: bounty.credits.toLocaleString() }) }}</span>
      · {{ t('community.dao.detail.deadline', { date: bounty.deadline }) }}
    </p>
    <p v-if="bounty.claimantUsername" class="mt-1 text-[11px] text-muted">{{ t('community.dao.bounty.claimant', { name: `@${bounty.claimantUsername}` }) }}</p>
    <p v-if="bounty.submissionUrl" class="mt-1 truncate text-[11px]">
      <a :href="bounty.submissionUrl" target="_blank" rel="noopener nofollow" class="text-primary hover:underline">{{ bounty.submissionUrl }}</a>
    </p>
    <p v-if="bounty.submissionNote" class="mt-1 whitespace-pre-wrap text-[11px] text-muted">{{ bounty.submissionNote }}</p>

    <template v-if="!isPayout">
      <div v-if="bounty.status === 'open' && member?.linked" class="mt-2.5">
        <UButton size="xs" icon="i-lucide-hand" :loading="busy === 'claim'" :label="t('community.dao.bounty.claim')" @click="claim" />
      </div>

      <div v-else-if="mine && (bounty.status === 'claimed' || bounty.status === 'submitted')" class="mt-2.5 flex flex-col gap-1.5">
        <UInput v-model="url" size="xs" type="url" :placeholder="t('community.dao.bounty.urlPlaceholder')" />
        <UTextarea v-model="note" size="xs" :rows="2" autoresize :placeholder="t('community.dao.bounty.notePlaceholder')" />
        <div class="flex gap-1.5">
          <UButton size="xs" icon="i-lucide-send" :loading="busy === 'submit'" :disabled="!url.trim()" :label="t('community.dao.bounty.submit')" @click="submit" />
          <UButton v-if="bounty.status === 'claimed'" size="xs" variant="ghost" color="neutral" :loading="busy === 'release'" :label="t('community.dao.bounty.release')" @click="release" />
        </div>
      </div>

      <div v-else-if="bounty.status === 'submitted' && member?.isCouncil" class="mt-2.5">
        <UButton size="xs" icon="i-lucide-badge-dollar-sign" :loading="busy === 'payout'" :label="t('community.dao.bounty.draftPayout')" @click="payout" />
        <p class="mt-1 text-[10px] text-dimmed">{{ t('community.dao.bounty.payoutHint') }}</p>
      </div>

      <div v-if="bounty.payoutProposalId" class="mt-2.5">
        <UButton size="xs" variant="soft" icon="i-lucide-vote" :label="t('community.dao.bounty.openPayout')" @click="emit('open', bounty.payoutProposalId!)" />
      </div>
    </template>
  </div>
</template>
