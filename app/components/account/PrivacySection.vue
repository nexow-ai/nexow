<script setup lang="ts">
// Account → Privacy. Shows which storage mode the account is in and runs the two
// privacy-mode moves:
//
//   cloud → local  "everything leaves the cloud": typed confirmation (destructive
//                  at the cloud end — other devices lose access, bots pause,
//                  broker credentials are deleted), then activatePrivacyMode().
//   local → cloud  plain confirmation (the device copy is uploaded before it is
//                  removed), then deactivatePrivacyMode().
//
// Self-contained: no emits, no global state beyond storageModeRef() — a later
// sweep mounts it into the Account panel.
import { storageModeRef } from '~/sync/mode'
import { POST_VISIBILITIES, POST_VISIBILITY_ICONS, asPostVisibility } from '~/utils/community/postVisibility'
import { notify } from '~/utils/notify'
import {
  activatePrivacyMode,
  deactivatePrivacyMode,
  retryCloudWipe,
  BotsAlreadyRemovedError,
  type ActivatePrivacySummary,
  type DeactivatePrivacySummary,
  type PrivacyProgressStep
} from '~/sync/privacyMode'

const { t } = useI18n({ useScope: 'global' })

const mode = storageModeRef()
const isPrivate = computed(() => mode.value === 'local')

// Default audience for new posts (the composer pre-selects it; every post can
// still be published with, or later switched to, any tier).
const auth = useAuth()
const savingVisibility = ref(false)
const defaultVisibility = computed(() => asPostVisibility(auth.profile.value?.default_post_visibility))
const visibilityItems = computed(() => POST_VISIBILITIES.map((tier) => ({
  value: tier,
  label: t(`community.visibility.${tier}`),
  icon: POST_VISIBILITY_ICONS[tier]
})))

async function setDefaultVisibility(tier: string | null) {
  if (!tier || tier === defaultVisibility.value || savingVisibility.value) return
  savingVisibility.value = true
  const { error } = await auth.updateProfile({ default_post_visibility: tier })
  savingVisibility.value = false
  if (error) notify({ level: 'error', title: t('account.privacy.postDefault.saveFailed') })
}

// --- confirmation modals -----------------------------------------------------
const confirmActivateOpen = ref(false)
const confirmDeactivateOpen = ref(false)
// Typed confirmation for the "data leaves the cloud" direction.
const typed = ref('')
const confirmWord = computed(() => t('account.privacy.activate.confirmWord'))
const typedOk = computed(
  () => typed.value.trim().toLowerCase() === confirmWord.value.trim().toLowerCase()
)

// --- move state ----------------------------------------------------------------
const running = ref<null | 'activate' | 'deactivate'>(null)
const step = ref<PrivacyProgressStep | null>(null)
const error = ref<string | null>(null)
// False when the failure happened AFTER bots were deleted from the cloud — the
// "nothing was lost" reassurance would then be a lie (broker credentials are
// unrecoverable by design).
const errorNothingLost = ref(true)
const activated = ref<ActivatePrivacySummary | null>(null)
const deactivated = ref<DeactivatePrivacySummary | null>(null)
const wipeRetrying = ref(false)

function requestToggle(next: boolean) {
  if (running.value || next === isPrivate.value) return
  error.value = null
  if (next) {
    typed.value = ''
    confirmActivateOpen.value = true
  } else {
    confirmDeactivateOpen.value = true
  }
}

async function runActivate() {
  if (!typedOk.value || running.value) return
  confirmActivateOpen.value = false
  running.value = 'activate'
  step.value = null
  error.value = null
  errorNothingLost.value = true
  activated.value = null
  deactivated.value = null
  try {
    activated.value = await activatePrivacyMode((s) => {
      step.value = s
    })
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    errorNothingLost.value = !(e instanceof BotsAlreadyRemovedError)
  } finally {
    running.value = null
    step.value = null
  }
}

async function runDeactivate() {
  if (running.value) return
  running.value = 'deactivate'
  step.value = null
  error.value = null
  errorNothingLost.value = true
  activated.value = null
  deactivated.value = null
  try {
    deactivated.value = await deactivatePrivacyMode((s) => {
      step.value = s
    })
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    running.value = null
    step.value = null
  }
}

/** The move to this device succeeded but the cloud deletion failed — retry it. */
async function retryWipe() {
  if (wipeRetrying.value) return
  wipeRetrying.value = true
  try {
    await retryCloudWipe()
    if (activated.value) {
      const { cloudWipeError: _cleared, ...rest } = activated.value
      activated.value = rest
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    wipeRetrying.value = false
  }
}
</script>

<template>
  <!-- Anchored: the "Where your data goes" card (SecurityAiKeyCard) links here. -->
  <section id="account-privacy-section" class="flex scroll-mt-2 flex-col gap-3">
    <div class="flex items-center gap-1.5">
      <UIcon name="i-lucide-shield" class="size-3.5 text-muted" />
      <span class="text-xs font-medium text-muted">{{ t('account.privacy.title') }}</span>
    </div>

    <!-- Current mode -->
    <div class="flex items-start gap-2 rounded-md border border-default bg-default/50 p-3">
      <UIcon
        :name="isPrivate ? 'i-lucide-hard-drive' : 'i-lucide-cloud'"
        class="mt-0.5 size-4 shrink-0"
        :class="isPrivate ? 'text-warning' : 'text-primary'"
      />
      <div class="min-w-0">
        <p class="text-xs font-medium text-highlighted">
          {{ isPrivate ? t('account.privacy.modeLocal') : t('account.privacy.modeCloud') }}
        </p>
        <p class="text-[11px] text-dimmed">
          {{ isPrivate ? t('account.privacy.statusLocal') : t('account.privacy.statusCloud') }}
        </p>
      </div>
    </div>

    <!-- Default audience for new posts -->
    <div class="flex flex-col gap-2 rounded-md border border-default bg-default/50 p-3">
      <div class="min-w-0">
        <p class="text-xs font-medium text-highlighted">{{ t('account.privacy.postDefault.title') }}</p>
        <p class="text-[11px] text-dimmed">{{ t('account.privacy.postDefault.desc') }}</p>
      </div>
      <UiSegmentedControl
        :model-value="defaultVisibility"
        :items="visibilityItems"
        size="xs"
        @update:model-value="setDefaultVisibility"
      />
    </div>

    <!-- The trade, spelled out -->
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <div class="rounded-md border border-default p-2.5">
        <p class="flex items-center gap-1 text-[11px] font-medium text-highlighted">
          <UIcon name="i-lucide-cloud" class="size-3 shrink-0" />
          {{ t('account.privacy.trade.cloudTitle') }}
        </p>
        <p class="pt-1 text-[11px] text-dimmed">{{ t('account.privacy.trade.cloudBody') }}</p>
      </div>
      <div class="rounded-md border border-default p-2.5">
        <p class="flex items-center gap-1 text-[11px] font-medium text-highlighted">
          <UIcon name="i-lucide-shield" class="size-3 shrink-0" />
          {{ t('account.privacy.trade.localTitle') }}
        </p>
        <p class="pt-1 text-[11px] text-dimmed">{{ t('account.privacy.trade.localBody') }}</p>
      </div>
    </div>

    <!-- The switch -->
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <span class="text-xs text-highlighted">{{ t('account.privacy.switchLabel') }}</span>
        <p class="text-[11px] text-dimmed">{{ t('account.privacy.switchHint') }}</p>
      </div>
      <USwitch
        :model-value="isPrivate"
        :disabled="!!running"
        size="sm"
        class="mt-0.5 shrink-0"
        @update:model-value="requestToggle"
      />
    </div>

    <!-- In flight -->
    <div
      v-if="running"
      class="flex items-start gap-2 rounded-md border border-primary/40 bg-primary/5 p-3"
    >
      <UIcon name="i-lucide-loader-circle" class="mt-0.5 size-4 shrink-0 animate-spin text-primary" />
      <div class="min-w-0">
        <p class="text-xs font-medium text-highlighted">{{ t('account.privacy.progress') }}</p>
        <p v-if="step" class="text-[11px] text-dimmed">{{ t(`account.privacy.steps.${step}`) }}</p>
      </div>
    </div>

    <!-- Failed -->
    <div
      v-else-if="error"
      class="flex items-start gap-2 rounded-md border border-error/40 bg-error/5 p-3"
    >
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-error" />
      <div class="min-w-0">
        <p class="text-xs font-medium text-highlighted">
          {{ t('account.privacy.error', { message: error }) }}
        </p>
        <p class="text-[11px] text-dimmed">
          {{ errorNothingLost ? t('account.privacy.errorNothingLost') : t('account.privacy.errorBotsRemoved') }}
        </p>
      </div>
    </div>

    <!-- Completed: cloud → device -->
    <div v-else-if="activated" class="flex flex-col gap-2">
      <div class="flex items-start gap-2 rounded-md border border-success/40 bg-success/5 p-3">
        <UIcon name="i-lucide-shield-check" class="mt-0.5 size-4 shrink-0 text-success" />
        <div class="min-w-0 flex flex-col gap-1">
          <p class="text-xs font-medium text-highlighted">{{ t('account.privacy.done.activated') }}</p>
          <p v-if="activated.botsStashed" class="text-[11px] text-dimmed">
            {{ t('account.privacy.done.botsStashed', activated.botsStashed) }}
            {{ t('account.privacy.done.botsCreds') }}
          </p>
        </div>
      </div>
      <div
        v-if="activated.undecryptable.length"
        class="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-3"
      >
        <UIcon name="i-lucide-key-round" class="mt-0.5 size-4 shrink-0 text-warning" />
        <p class="text-[11px] text-dimmed">
          {{ t('account.privacy.done.undecryptable', { names: activated.undecryptable.join(', ') }) }}
        </p>
      </div>
      <div
        v-if="activated.cloudWipeError"
        class="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-3"
      >
        <UIcon name="i-lucide-cloud-alert" class="mt-0.5 size-4 shrink-0 text-warning" />
        <div class="min-w-0 flex-1">
          <p class="text-[11px] text-dimmed">
            {{ t('account.privacy.done.cloudWipeFailed', { message: activated.cloudWipeError }) }}
          </p>
        </div>
        <UButton
          :label="t('account.privacy.done.retryWipe')"
          color="warning"
          variant="subtle"
          size="3xs"
          :loading="wipeRetrying"
          @click="retryWipe"
        />
      </div>
    </div>

    <!-- Completed: device → cloud -->
    <div v-else-if="deactivated" class="flex flex-col gap-2">
      <div class="flex items-start gap-2 rounded-md border border-success/40 bg-success/5 p-3">
        <UIcon name="i-lucide-cloud-check" class="mt-0.5 size-4 shrink-0 text-success" />
        <div class="min-w-0 flex flex-col gap-1">
          <p class="text-xs font-medium text-highlighted">{{ t('account.privacy.done.deactivated') }}</p>
          <p v-if="deactivated.botsRestored" class="text-[11px] text-dimmed">
            {{ t('account.privacy.done.botsRestored', deactivated.botsRestored) }}
          </p>
        </div>
      </div>
      <div
        v-if="deactivated.botsRestoreFailed"
        class="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-3"
      >
        <UIcon name="i-lucide-bot" class="mt-0.5 size-4 shrink-0 text-warning" />
        <p class="text-[11px] text-dimmed">{{ t('account.privacy.done.botsRestoreFailed') }}</p>
      </div>
    </div>

    <!-- Typed confirmation: the "data leaves the cloud" direction -->
    <UiModal
      v-model:open="confirmActivateOpen"
      :title="t('account.privacy.activate.title')"
      :description="t('account.privacy.activate.body')"
    >
      <template #body>
        <div class="flex flex-col gap-2">
          <p class="text-xs text-dimmed">
            {{ t('account.privacy.activate.typeToConfirm', { word: confirmWord }) }}
          </p>
          <UInput
            v-model="typed"
            size="sm"
            :placeholder="confirmWord"
            @keyup.enter="runActivate"
          />
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('account.privacy.activate.cancel')"
            color="neutral"
            variant="soft"
            @click="confirmActivateOpen = false"
          />
          <UButton
            :label="t('account.privacy.activate.confirm')"
            color="warning"
            icon="i-lucide-hard-drive-download"
            :disabled="!typedOk"
            :ui="{ leadingIcon: 'size-4' }"
            @click="runActivate"
          />
        </div>
      </template>
    </UiModal>

    <!-- Plain confirmation: back to the cloud -->
    <UiConfirmModal
      v-model:open="confirmDeactivateOpen"
      :title="t('account.privacy.deactivate.title')"
      :description="t('account.privacy.deactivate.body')"
      :confirm-label="t('account.privacy.deactivate.confirm')"
      confirm-color="primary"
      confirm-icon="i-lucide-cloud-upload"
      :cancel-label="t('account.privacy.deactivate.cancel')"
      @confirm="runDeactivate"
    />
  </section>
</template>
