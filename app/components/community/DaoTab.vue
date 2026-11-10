<script setup lang="ts">
// The Nexow DAO tab. Until this deployment's DAO is bootstrapped (env) and
// migrated (0179–0181), it shows the pre-launch teaser. Once live: a header with
// both treasuries, then Proposals / Treasury / You, and a proposal detail modal
// that `/?community=dao&proposal=<id>` opens directly.
//
// Governance itself is on chain (SPL Governance on Solana); this surface only ever
// asks the server to build transactions and the member's wallet to sign them.

const props = defineProps<{ initialProposalId?: string | null }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const route = useRoute()
const router = useRouter()
const { urlSync } = useUrlBehavior()

type Inner = 'proposals' | 'treasury' | 'you'
const inner = ref<Inner>('proposals')
const innerItems = computed(() => [
  { value: 'proposals', label: t('community.dao.tabs.proposals'), icon: 'i-lucide-vote' },
  { value: 'treasury', label: t('community.dao.tabs.treasury'), icon: 'i-lucide-vault' },
  { value: 'you', label: t('community.dao.tabs.you'), icon: 'i-lucide-user-round' }
])

const openProposalId = ref<string | null>(props.initialProposalId ?? null)
const composerOpen = ref(false)

watch(() => props.initialProposalId, (id) => {
  if (id) openProposalId.value = id
})

// Mirror the open proposal into the URL so the address bar is always a shareable
// link to what is on screen (and clear it when the detail closes).
watch(openProposalId, (id) => {
  if (!import.meta.client || route.path !== '/') return
  if (!urlSync.value) return
  const current = route.query.proposal ? String(route.query.proposal) : null
  if (current === id) return
  const query = { ...route.query }
  if (id) query.proposal = id
  else delete query.proposal
  void router.replace({ query })
})

onMounted(async () => {
  await dao.load()
  if (dao.enabled.value) dao.startRealtime()
})
onBeforeUnmount(() => dao.stopRealtime())
watch(() => auth.isAuthenticated.value, () => void dao.loadMembership())

function onCreated(id: string) {
  composerOpen.value = false
  inner.value = 'proposals'
  openProposalId.value = id
  void dao.loadProposals()
  void dao.loadMembership()
}
</script>

<template>
  <CommunityDaoTeaser v-if="!dao.enabled.value" :reason="dao.config.value?.reason" />
  <div v-else class="dao-live flex h-full flex-col overflow-hidden">
    <CommunityDaoHeader class="shrink-0" />
    <div class="shrink-0 px-3 pb-2">
      <UiSegmentedControl v-model="inner" :items="innerItems" size="xs" fill />
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
      <CommunityDaoProposalList
        v-if="inner === 'proposals'"
        @open="openProposalId = $event"
        @compose="composerOpen = true"
      />
      <CommunityDaoTreasury v-else-if="inner === 'treasury'" @open="openProposalId = $event" />
      <CommunityDaoYou v-else @open="openProposalId = $event" @compose="composerOpen = true" />
    </div>

    <CommunityDaoProposalDetail v-model:proposal-id="openProposalId" />
    <CommunityDaoProposalComposer v-model:open="composerOpen" @created="onCreated" />
  </div>
</template>
