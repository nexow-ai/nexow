<script setup lang="ts">
// Where your prompts go, and who holds the key that pays for them.
//
// This is the question people actually mean when they open a security panel in an
// AI app. This card states it in one place, for the model the builder ACTUALLY runs
// (a Nexow model or one on the user's own key from Connections → AI), and links to
// the controls that change it rather than duplicating them.
//
// Two independent axes, deliberately drawn apart because conflating them is the
// usual source of confusion:
//
//   AI processing   private (your own provider key, browser → provider) vs
//                   platform (our account, our server, metered in credits).
//   Data storage    local (privacy mode — this device only) vs cloud (replicated,
//                   which is what makes other devices, bots and agents work).
//
// You can hold any combination. The card says what each one means for you today
// and what it does not protect against, because a security page that only lists
// wins teaches people to trust it for things it never claimed.
import { computed } from 'vue'
import { storageModeRef } from '~/sync/mode'

const { t } = useI18n({ useScope: 'global' })
const { mode } = useApiKey()
const { privateReady: hasKey } = useBuilderProvider()
const { openConnectorsTab } = useVenueConnectorLink()
const appLock = useAppLock()
const storage = storageModeRef()

const isPrivateAi = computed(() => mode.value === 'private')
const isLocalStorage = computed(() => storage.value === 'local')

/** Where the BYOK key is sealed at rest — the honest answer depends on the storage
 *  mode, and people ask about exactly this. */
/** The storage switch is PrivacySection, rendered just below this card. */
function showStorageSwitch() {
  document.getElementById('account-privacy-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

const keyHome = computed(() =>
  isLocalStorage.value
    ? t('account.security.ai.keyHomeDevice')
    : t('account.security.ai.keyHomeVault')
)
</script>

<template>
  <AccountSecurityControl
    icon="i-lucide-sparkles"
    :title="t('account.security.ai.title')"
    :summary="t('account.security.ai.summary')"
  >
    <!-- The two axes as two rows, each showing the mode this account is in right
         now beside the one control that changes it. Own model keys live in
         Connections → AI; the storage switch is the privacy section right below. -->
    <ul class="flex flex-col divide-y divide-default overflow-hidden rounded-lg border border-default bg-default/40">
      <li class="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        <div class="flex min-w-0 flex-1 basis-56 items-center gap-2.5">
          <UIcon
            :name="isPrivateAi ? 'i-lucide-key-round' : 'i-lucide-server'"
            class="size-4 shrink-0"
            :class="isPrivateAi ? 'text-success' : 'text-primary'"
          />
          <div class="min-w-0">
            <p class="text-xs text-dimmed">{{ t('account.security.ai.axisAi') }}</p>
            <p class="text-sm font-medium text-highlighted">
              {{ isPrivateAi ? t('account.security.ai.privateTitle') : t('account.security.ai.platformTitle') }}
            </p>
          </div>
        </div>
        <UButton
          :label="t('account.security.ai.manage')"
          icon="i-lucide-settings-2"
          color="neutral"
          variant="subtle"
          size="xs"
          @click="openConnectorsTab('ai')"
        />
      </li>
      <li class="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        <div class="flex min-w-0 flex-1 basis-56 items-center gap-2.5">
          <UIcon
            :name="isLocalStorage ? 'i-lucide-hard-drive' : 'i-lucide-cloud'"
            class="size-4 shrink-0"
            :class="isLocalStorage ? 'text-warning' : 'text-primary'"
          />
          <div class="min-w-0">
            <p class="text-xs text-dimmed">{{ t('account.security.ai.axisStorage') }}</p>
            <p class="text-sm font-medium text-highlighted">
              {{ isLocalStorage ? t('account.security.ai.localTitle') : t('account.security.ai.cloudTitle') }}
            </p>
          </div>
        </div>
        <UButton
          :label="t('account.security.ai.manageStorage')"
          :icon="isLocalStorage ? 'i-lucide-hard-drive' : 'i-lucide-cloud'"
          color="neutral"
          variant="subtle"
          size="xs"
          @click="showStorageSwitch"
        />
      </li>
    </ul>

    <!-- Actionable, so it stays out of the fold. -->
    <p v-if="isPrivateAi && !hasKey" class="flex items-start gap-2 text-xs text-warning">
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0" />
      <span>{{ t('account.security.ai.noKey') }}</span>
    </p>

    <template #details>
      <p>{{ t('account.security.ai.description') }}</p>
      <p>{{ isPrivateAi ? t('account.security.ai.privateBody') : t('account.security.ai.platformBody') }}</p>
      <p v-if="isPrivateAi && hasKey">{{ keyHome }}</p>
      <p>{{ isLocalStorage ? t('account.security.ai.localBody') : t('account.security.ai.cloudBody') }}</p>
      <!-- The limit, stated plainly. -->
      <p class="flex items-start gap-1.5">
        <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" />
        <span>
          {{ isPrivateAi ? t('account.security.ai.privateLimit') : t('account.security.ai.platformLimit') }}
        </span>
      </p>
      <p v-if="!appLock.enabled.value" class="flex items-start gap-1.5">
        <UIcon name="i-lucide-lock-keyhole" class="mt-0.5 size-3.5 shrink-0" />
        <span>{{ t('account.security.ai.pinNudge') }}</span>
      </p>
    </template>
  </AccountSecurityControl>
</template>
