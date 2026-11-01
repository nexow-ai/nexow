<script setup lang="ts">
// Live ballots first, then the closed ones. "New proposal" for members whose
// on-chain weight meets the governance's minimum (gold reputation), one live
// proposal at a time.
import { DAO_PROPOSE_MIN_WEIGHT } from '~/dao/weight'

const emit = defineEmits<{ open: [id: string]; compose: [] }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const { openAuth } = useAuthModal()
const showClosed = ref(false)

const canCompose = computed(() => !!dao.membership.value?.canPropose && !dao.membership.value?.activeProposalId)
const composeHint = computed(() => {
  const m = dao.membership.value
  if (!auth.isAuthenticated.value) return t('community.dao.list.hintSignIn')
  if (!m?.linked) return t('community.dao.list.hintJoin')
  if (m.activeProposalId) return t('community.dao.list.hintActive')
  if (!m.canPropose) return t('community.dao.list.hintWeight', { n: DAO_PROPOSE_MIN_WEIGHT })
  return ''
})

function compose() {
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  emit('compose')
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between gap-2 px-0.5">
      <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('community.dao.list.live') }}</p>
      <UButton
        size="xs"
        icon="i-lucide-plus"
        :label="t('community.dao.list.new')"
        :disabled="auth.isAuthenticated.value && !canCompose"
        @click="compose"
      />
    </div>
    <p v-if="composeHint" class="px-0.5 text-[11px] leading-snug text-dimmed">{{ composeHint }}</p>

    <div v-if="dao.loading.value && !dao.live.value.length" class="flex justify-center py-6">
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
    </div>
    <div v-else-if="!dao.live.value.length" class="rounded-xl border border-dashed border-default px-3 py-5 text-center">
      <UIcon name="i-lucide-vote" class="mx-auto size-5 text-dimmed" />
      <p class="mt-1.5 text-[12px] text-muted">{{ t('community.dao.list.empty') }}</p>
    </div>
    <CommunityDaoProposalCard
      v-for="proposal in dao.live.value"
      :key="proposal.id"
      :proposal="proposal"
      @open="emit('open', $event)"
    />

    <button
      v-if="dao.closed.value.length"
      type="button"
      class="mt-2 flex items-center gap-1 px-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed hover:text-muted"
      @click="showClosed = !showClosed"
    >
      <UIcon :name="showClosed ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
      {{ t('community.dao.list.closed', { n: dao.closed.value.length }) }}
    </button>
    <template v-if="showClosed">
      <CommunityDaoProposalCard
        v-for="proposal in dao.closed.value"
        :key="proposal.id"
        :proposal="proposal"
        @open="emit('open', $event)"
      />
    </template>
  </div>
</template>
