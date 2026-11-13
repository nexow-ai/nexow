<script setup lang="ts">
// Write a proposal. Three steps:
//   1. the form — one shape per kind (roadmap, grant, bounty, revenue share);
//   2. the cost — the server drafts the on-chain proposal and says what the author's
//      wallet will spend (rent + a refundable deposit; authors pay for proposals,
//      Nexow sponsors votes);
//   3. sign in Phantom — create (+ insert the payment) + sign off, relayed by the
//      server; voting opens the moment it lands.
import type { DaoBuiltProposal, DaoRewardPreview } from '~/dao/types'
import { daoErrorCode, daoFetch } from '~/composables/dao/useDao'
import { submitDaoDraft } from '~/composables/dao/useDaoProposal'
import {
  DAO_BODY_MAX,
  DAO_MAX_FEE_BPS,
  DAO_REWARD_WINDOWS,
  DAO_ROADMAP_AREAS,
  DAO_TITLE_MAX,
  DAO_TITLE_MIN,
  type DaoProposalKind
} from '~/dao/payload'
import { DAO_KIND_STYLE, lamportsToSol } from '~/dao/display'
import { parsePrice } from '~/marketplace/usdc'
import { notify } from '~/utils/notify'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ initialKind?: DaoProposalKind }>()
const emit = defineEmits<{ created: [id: string] }>()

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()

const kind = ref<DaoProposalKind>('roadmap')
const title = ref('')
const body = ref('')
const area = ref<(typeof DAO_ROADMAP_AREAS)[number]>('product')
const recipient = ref('')
const usdc = ref('')
const credits = ref('')
const deadline = ref('')
const mode = ref<'dao_fee' | 'reward_round'>('dao_fee')
const feePct = ref('1')
const windowDays = ref<(typeof DAO_REWARD_WINDOWS)[number]>(30)
const totalCredits = ref('')
const topN = ref('10')
const preview = ref<DaoRewardPreview | null>(null)

const step = ref<'form' | 'confirm' | 'signing'>('form')
const built = ref<DaoBuiltProposal | null>(null)
const busy = ref(false)

const kindItems = computed(() => (['roadmap', 'grant', 'bounty', 'revenue_share'] as const).map(value => ({
  value, label: t(`community.dao.kinds.${value}`), icon: DAO_KIND_STYLE[value]?.icon
})))
const areaItems = computed(() => DAO_ROADMAP_AREAS.map(value => ({ value, label: t(`community.dao.areas.${value}`) })))
const modeItems = computed(() => [
  { value: 'dao_fee', label: t('community.dao.composer.modeFee') },
  { value: 'reward_round', label: t('community.dao.composer.modeReward') }
])
const windowItems = computed(() => DAO_REWARD_WINDOWS.map(value => ({ value, label: t('community.dao.composer.days', { n: value }) })))

const centsOf = (value: string) => {
  const price = parsePrice(value || '0')
  return price == null ? Number.NaN : Math.round(price * 100)
}
const creditsOf = (value: string) => (value.trim() ? Math.floor(Number(value)) : 0)

const titleOk = computed(() => title.value.trim().length >= DAO_TITLE_MIN && title.value.trim().length <= DAO_TITLE_MAX)

function payload(): Record<string, unknown> {
  switch (kind.value) {
    case 'roadmap':
      return { area: area.value }
    case 'grant':
      return { recipientUsername: recipient.value.trim(), usdcCents: centsOf(usdc.value), credits: creditsOf(credits.value) }
    case 'bounty':
      return { usdcCents: centsOf(usdc.value), credits: creditsOf(credits.value), deadline: deadline.value }
    case 'revenue_share':
      return mode.value === 'dao_fee'
        ? { mode: 'dao_fee', feeBps: Math.round(Number(feePct.value) * 100) }
        : { mode: 'reward_round', windowDays: windowDays.value, totalCredits: creditsOf(totalCredits.value), topN: Number(topN.value) || 10 }
  }
}

async function loadPreview() {
  try {
    preview.value = await daoFetch<DaoRewardPreview>('/api/dao/rewards/preview', {
      method: 'POST',
      body: { windowDays: windowDays.value, totalCredits: creditsOf(totalCredits.value), topN: Number(topN.value) || 10 }
    })
  } catch (err) {
    preview.value = null
    notify({ level: 'error', title: t(`community.dao.errors.${daoErrorCode(err)}`, t('community.dao.errors.unknown')) })
  }
}

async function draft() {
  busy.value = true
  try {
    built.value = await daoFetch<DaoBuiltProposal>('/api/dao/proposals', {
      method: 'POST',
      body: { kind: kind.value, title: title.value, body: body.value, payload: payload() }
    })
    step.value = 'confirm'
  } catch (err) {
    const e = err as { data?: { data?: { detail?: string } } }
    const code = daoErrorCode(err)
    const detail = code === 'invalid' ? e?.data?.data?.detail : undefined
    notify({
      level: 'error',
      title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')),
      description: detail ? t(`community.dao.payloadErrors.${detail}`, detail) : undefined
    })
  } finally {
    busy.value = false
  }
}

async function sign() {
  if (!built.value) return
  step.value = 'signing'
  try {
    const proposal = await submitDaoDraft(built.value)
    notify({ level: 'success', title: t('community.dao.composer.created') })
    reset()
    emit('created', proposal.id)
  } catch (err) {
    step.value = 'confirm'
    const code = daoErrorCode(err)
    if (code !== 'rejected') notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
  }
}

function reset() {
  step.value = 'form'
  built.value = null
  title.value = ''
  body.value = ''
  recipient.value = ''
  usdc.value = ''
  credits.value = ''
  deadline.value = ''
  totalCredits.value = ''
  preview.value = null
}

watch(open, (v) => {
  // Opened from a template ("Fund a bounty"…): start on that kind.
  if (v && props.initialKind && step.value === 'form') kind.value = props.initialKind
  if (!v && step.value !== 'signing') {
    step.value = 'form'
    built.value = null
  }
})
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.dao.composer.title')" :ui="{ content: 'sm:max-w-xl' }">
    <template #body>
      <div v-if="step === 'form'" class="flex flex-col gap-3">
        <UiSegmentedControl v-model="kind" :items="kindItems" size="xs" fill />
        <p class="text-[11px] leading-snug text-muted">{{ t(`community.dao.composer.help.${kind}`) }}</p>

        <UFormField :label="t('community.dao.composer.titleLabel')" required>
          <UInput v-model="title" class="w-full" :maxlength="DAO_TITLE_MAX" :placeholder="t('community.dao.composer.titlePlaceholder')" />
        </UFormField>
        <UFormField :label="t('community.dao.composer.bodyLabel')">
          <UTextarea v-model="body" class="w-full" :rows="5" autoresize :maxlength="DAO_BODY_MAX" :placeholder="t('community.dao.composer.bodyPlaceholder')" />
        </UFormField>

        <UFormField v-if="kind === 'roadmap'" :label="t('community.dao.composer.areaLabel')">
          <USelect v-model="area" :items="areaItems" value-key="value" class="w-full" />
        </UFormField>

        <template v-if="kind === 'grant'">
          <UFormField :label="t('community.dao.composer.recipientLabel')" :hint="t('community.dao.composer.recipientHint')">
            <UInput v-model="recipient" class="w-full" placeholder="username" />
          </UFormField>
        </template>

        <div v-if="kind === 'grant' || kind === 'bounty'" class="grid grid-cols-2 gap-2">
          <UFormField :label="t('community.dao.composer.usdcLabel')">
            <UInput v-model="usdc" inputmode="decimal" placeholder="0.00" class="w-full" />
          </UFormField>
          <UFormField :label="t('community.dao.composer.creditsLabel')">
            <UInput v-model="credits" inputmode="numeric" placeholder="0" class="w-full" />
          </UFormField>
        </div>
        <UFormField v-if="kind === 'bounty'" :label="t('community.dao.composer.deadlineLabel')">
          <UInput v-model="deadline" type="date" class="w-full" />
        </UFormField>

        <template v-if="kind === 'revenue_share'">
          <UiSegmentedControl v-model="mode" :items="modeItems" size="xs" fill />
          <UFormField v-if="mode === 'dao_fee'" :label="t('community.dao.composer.feeLabel')" :hint="t('community.dao.composer.feeHint', { max: DAO_MAX_FEE_BPS / 100 })">
            <UInput v-model="feePct" inputmode="decimal" class="w-full" />
          </UFormField>
          <template v-else>
            <div class="grid grid-cols-3 gap-2">
              <UFormField :label="t('community.dao.composer.windowLabel')">
                <USelect v-model="windowDays" :items="windowItems" value-key="value" class="w-full" />
              </UFormField>
              <UFormField :label="t('community.dao.composer.poolLabel')">
                <UInput v-model="totalCredits" inputmode="numeric" class="w-full" />
              </UFormField>
              <UFormField :label="t('community.dao.composer.topLabel')">
                <UInput v-model="topN" inputmode="numeric" class="w-full" />
              </UFormField>
            </div>
            <UButton size="xs" variant="soft" icon="i-lucide-list-ordered" :label="t('community.dao.composer.preview')" :disabled="!(creditsOf(totalCredits) > 0)" @click="loadPreview" />
            <ul v-if="preview" class="grid grid-cols-2 gap-x-3 gap-y-0.5 rounded-lg bg-elevated/50 p-2 text-[11px] text-muted">
              <li v-if="!preview.recipients.length" class="col-span-2">{{ t('community.dao.composer.previewEmpty') }}</li>
              <li v-for="r in preview.recipients" :key="r.userId" class="flex justify-between gap-2">
                <span class="truncate">@{{ r.username }} · {{ t('community.dao.composer.installs', { n: r.installs }) }}</span>
                <span class="tabular-nums text-highlighted">{{ r.credits.toLocaleString() }}</span>
              </li>
            </ul>
          </template>
        </template>

        <div class="flex justify-end">
          <UButton :loading="busy" :disabled="!titleOk" icon="i-lucide-arrow-right" :label="t('community.dao.composer.next')" @click="draft" />
        </div>
      </div>

      <div v-else class="flex flex-col gap-3">
        <div class="rounded-xl border border-default bg-elevated/30 p-3 text-[12px] text-muted">
          <p class="font-medium text-highlighted">{{ t('community.dao.composer.costTitle') }}</p>
          <p class="mt-1">{{ t('community.dao.composer.costBody', { sol: lamportsToSol(built?.estimatedCostLamports ?? 0) }) }}</p>
          <p class="mt-1 text-[11px] text-dimmed">{{ t('community.dao.composer.costNote') }}</p>
        </div>
        <p v-if="!wallet.installed.value" class="text-[11px] text-warning">{{ t('community.dao.treasury.needsPhantom') }}</p>
        <div class="flex justify-between gap-2">
          <UButton variant="ghost" color="neutral" :disabled="step === 'signing'" :label="t('community.dao.composer.back')" @click="step = 'form'" />
          <UButton icon="i-lucide-pen-line" :loading="step === 'signing'" :disabled="!wallet.installed.value" :label="t('community.dao.composer.sign')" @click="sign" />
        </div>
      </div>
    </template>
  </UiModal>
</template>
