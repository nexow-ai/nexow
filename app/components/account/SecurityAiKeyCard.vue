<script setup lang="ts">
// Where your prompts go, and who holds the key that pays for them.
//
// This is the question people actually mean when they open a security panel in an
// AI app, and until now the answer was scattered across the provider switch (now
// Connections → AI → Claude) and the privacy section (where data lives). This card states it
// in one place, for the mode the account is ACTUALLY in, and links to the control
// that changes it rather than duplicating it.
//
// Two independent axes, deliberately drawn apart because conflating them is the
// usual source of confusion:
//
//   AI processing   private (your own Anthropic key, browser → Anthropic) vs
//                   platform (our key, our server, metered in credits).
//   Data storage    local (privacy mode — this device only) vs cloud (replicated,
//                   which is what makes other devices, bots and agents work).
//
// You can hold any combination. The card says what each one means for you today
// and what it does not protect against, because a security page that only lists
// wins teaches people to trust it for things it never claimed.
import { computed } from 'vue'
import { storageModeRef } from '~/sync/mode'
import { CLAUDE_KEY_VENUE_ID } from '~/connections/connectionCatalog'

const { t } = useI18n({ useScope: 'global' })
const { mode, hasKey } = useApiKey()
const { openVenueConnector } = useVenueConnectorLink()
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
  <div class="flex flex-col gap-2.5 rounded-md border border-default p-3">
    <div class="flex items-start gap-2">
      <UIcon name="i-lucide-sparkles" class="mt-0.5 size-4 shrink-0 text-muted" />
      <div class="min-w-0 flex-1">
        <p class="text-xs font-medium text-highlighted">{{ t('account.security.ai.title') }}</p>
        <p class="mt-0.5 text-[11px] leading-relaxed text-dimmed">{{ t('account.security.ai.description') }}</p>
      </div>
    </div>

    <!-- The two axes, each showing the mode this account is in right now. -->
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <div class="rounded-md border border-default bg-default/40 p-2.5">
        <p class="flex items-center gap-1.5 text-[11px] font-medium text-highlighted">
          <UIcon
            :name="isPrivateAi ? 'i-lucide-key-round' : 'i-lucide-server'"
            class="size-3 shrink-0"
            :class="isPrivateAi ? 'text-success' : 'text-primary'"
          />
          {{ isPrivateAi ? t('account.security.ai.privateTitle') : t('account.security.ai.platformTitle') }}
        </p>
        <p class="pt-1 text-[11px] leading-relaxed text-dimmed">
          {{ isPrivateAi ? t('account.security.ai.privateBody') : t('account.security.ai.platformBody') }}
        </p>
        <p v-if="isPrivateAi && !hasKey" class="pt-1 text-[11px] text-warning">
          {{ t('account.security.ai.noKey') }}
        </p>
        <p v-else-if="isPrivateAi" class="pt-1 text-[11px] text-dimmed">{{ keyHome }}</p>
      </div>

      <div class="rounded-md border border-default bg-default/40 p-2.5">
        <p class="flex items-center gap-1.5 text-[11px] font-medium text-highlighted">
          <UIcon
            :name="isLocalStorage ? 'i-lucide-hard-drive' : 'i-lucide-cloud'"
            class="size-3 shrink-0"
            :class="isLocalStorage ? 'text-warning' : 'text-primary'"
          />
          {{ isLocalStorage ? t('account.security.ai.localTitle') : t('account.security.ai.cloudTitle') }}
        </p>
        <p class="pt-1 text-[11px] leading-relaxed text-dimmed">
          {{ isLocalStorage ? t('account.security.ai.localBody') : t('account.security.ai.cloudBody') }}
        </p>
      </div>
    </div>

    <!-- The limit, stated plainly. -->
    <p class="flex items-start gap-1.5 text-[11px] text-dimmed">
      <UIcon name="i-lucide-info" class="mt-0.5 size-3 shrink-0" />
      <span>
        {{ isPrivateAi ? t('account.security.ai.privateLimit') : t('account.security.ai.platformLimit') }}
      </span>
    </p>
    <p v-if="!appLock.enabled.value" class="flex items-start gap-1.5 text-[11px] text-dimmed">
      <UIcon name="i-lucide-lock-keyhole" class="mt-0.5 size-3 shrink-0 text-muted" />
      <span>{{ t('account.security.ai.pinNudge') }}</span>
    </p>

    <!-- One control per axis. The AI provider lives on the Claude connector
         (Connections → AI); the storage switch is the privacy section right below
         this card — sending people to General for it left them hunting for a
         setting General does not have. -->
    <div class="flex flex-wrap gap-2">
      <UButton
        :label="t('account.security.ai.manage')"
        icon="i-lucide-settings-2"
        color="neutral"
        variant="subtle"
        size="xs"
        @click="openVenueConnector(CLAUDE_KEY_VENUE_ID)"
      />
      <UButton
        :label="t('account.security.ai.manageStorage')"
        :icon="isLocalStorage ? 'i-lucide-hard-drive' : 'i-lucide-cloud'"
        color="neutral"
        variant="subtle"
        size="xs"
        @click="showStorageSwitch"
      />
    </div>
  </div>
</template>
