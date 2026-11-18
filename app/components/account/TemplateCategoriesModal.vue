<script setup lang="ts">
// The category picker as a big modal, for after onboarding: Settings → General →
// Browse examples. Same grid as the setup's interests step (TemplateCategoryPicker);
// confirming seeds the picks as a new Examples workspace and lands the user on it.
//
// Forced seeding: they asked, so neither the once-per-account flag nor a canvas
// already in use refuses them.

import { countExamples } from '~/onboarding/templateCategories'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ added: [workspaceId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { seedExampleWorkspaces, seeding } = useStarterPack()
const { setActiveWorkspace } = useDashboards()
const toast = useToast()

const picks = ref<string[]>([])
watch(open, (now) => { if (now) picks.value = [] })

const widgetCount = computed(() => countExamples(picks.value))

/** How long the modal holds on its loading state before getting out of the way. */
const MODAL_HOLD_MS = 3000

async function add() {
  // Themed workspaces are built in the background, each appearing as soon as it is
  // saved. The modal only waits for the first one (or MODAL_HOLD_MS), then closes.
  const { firstReady, done } = seedExampleWorkspaces({ categories: picks.value })
  const failed = () => toast.add({ title: t('account.starterPack.addFailed'), icon: 'i-lucide-triangle-alert', color: 'error' })
  let ids: string[] | null = null
  done.then((r) => { ids = r }, () => { ids = [] })
  await Promise.race([firstReady, new Promise<void>((resolve) => setTimeout(resolve, MODAL_HOLD_MS))])
  if (ids && !(ids as string[]).length) { failed(); return }
  open.value = false
  emit('added', '')
  done.then(
    (all) => {
      // Land them on the first new workspace only now, once everything exists.
      setActiveWorkspace(all[0]!)
      toast.add({ title: t('account.starterPack.added'), icon: 'i-lucide-check', color: 'primary' })
    },
    failed
  )
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('account.templateCategories.modalTitle')"
    :description="t('account.templateCategories.modalSubtitle')"
    :ui="{ content: 'sm:max-w-6xl w-[calc(100vw-2rem)] h-[min(54rem,calc(100dvh-2rem))] max-h-none', body: 'overflow-y-auto' }"
  >
    <template #body>
      <AccountTemplateCategoryPicker v-model="picks" />
    </template>
    <template #footer>
      <div class="flex w-full items-center gap-3">
        <p class="min-w-0 flex-1 truncate text-sm text-muted" aria-live="polite">
          <template v-if="picks.length">
            {{ t('account.templateCategories.summary', { screens: picks.length, widgets: widgetCount }, picks.length) }}
          </template>
          <template v-else>{{ t('account.templateCategories.none') }}</template>
        </p>
        <UButton
          color="primary"
          icon="i-lucide-sparkles"
          :loading="seeding"
          :disabled="!picks.length || seeding"
          data-action="add-examples"
          @click="add"
        >
          <template v-if="seeding">{{ t('account.templateCategories.adding') }}</template>
          <template v-else-if="picks.length">{{ t('account.templateCategories.add', { n: picks.length }, picks.length) }}</template>
          <template v-else>{{ t('account.templateCategories.addEmpty') }}</template>
        </UButton>
      </div>
    </template>
  </UiModal>
</template>
