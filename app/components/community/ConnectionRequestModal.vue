<script setup lang="ts">
// The "ask to connect" form: who you're asking, an optional note saying why,
// and an optional email you choose to share with them.
//
// Both fields are genuinely optional — sending with neither is a bare knock,
// which is exactly what following someone used to be. The email is not read
// from the account: it's prefilled from the signed-in address as a convenience
// and stays editable and clearable, so sharing it is always a decision. The
// hint under the field says so, because "optional" alone doesn't tell anyone
// who ends up seeing it.
import { notify } from '~/utils/notify'
import { CONNECTION_NOTE_MAX } from '~/composables/community/useConnectionRequests'

const props = defineProps<{
  /** The profile being asked. */
  profileId: string | null
  /** Their display name / handle, for the modal's title line. */
  name: string
  username?: string | null
  avatarUrl?: string | null
}>()

// No 'sent' event: the shared store refreshes the outgoing list itself, and
// every Connect button reads its state from there — so the surface behind this
// modal flips to "Requested" without being told.
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const requests = useConnectionRequests()

const note = ref('')
const email = ref('')
const shareEmail = ref(false)
const sending = ref(false)

const accountEmail = computed(() => auth.email.value ?? '')

// Fresh form every open: a stale note from a previous profile would be sent to
// the wrong person. The email toggle starts off — opt in, never opt out.
watch(open, (isOpen) => {
  if (!isOpen) return
  note.value = ''
  email.value = accountEmail.value
  shareEmail.value = false
  sending.value = false
})

const remaining = computed(() => CONNECTION_NOTE_MAX - note.value.trim().length)
const overLimit = computed(() => remaining.value < 0)

// Only shape-checked here; the RPC re-checks with the same rule. An empty field
// with the toggle on is simply "shared nothing", not an error.
const emailValid = computed(() => {
  const value = email.value.trim()
  if (!value) return true
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
})

const canSend = computed(() =>
  !!props.profileId && !sending.value && !overLimit.value && emailValid.value
)

async function send() {
  if (!canSend.value || !props.profileId) return
  sending.value = true
  const { error } = await requests.send(props.profileId, {
    note: note.value,
    email: shareEmail.value ? email.value : undefined
  })
  sending.value = false

  if (error === 'notSignedIn') return
  if (error) {
    notify({ level: 'error', title: t(`community.connect.errors.${error}`) })
    // A refusal that describes a state change on the server (they already asked,
    // you're already connected) leaves a form that can never succeed — close it
    // so the surface behind can re-render with the truth.
    if (['alreadyConnected', 'alreadyPending', 'incomingPending'].includes(error)) open.value = false
    return
  }

  notify({ level: 'success', title: t('community.connect.sent', { name: props.name }) })
  open.value = false
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.connect.title')">
    <template #body>
      <div class="flex flex-col gap-4">
        <div class="flex items-center gap-2.5">
          <UAvatar :src="avatarUrl ?? undefined" :alt="name" size="md" />
          <div class="min-w-0">
            <p class="truncate text-sm font-medium text-highlighted">{{ name }}</p>
            <p v-if="username" class="truncate text-xs text-primary">@{{ username }}</p>
          </div>
        </div>

        <p class="text-xs leading-5 text-muted">{{ t('community.connect.explainer') }}</p>

        <UFormField :label="t('community.connect.noteLabel')" :hint="t('community.connect.optional')">
          <UTextarea
            v-model="note"
            :rows="3"
            autoresize
            class="w-full"
            :maxrows="8"
            :placeholder="t('community.connect.notePlaceholder')"
            :disabled="sending"
          />
          <template #help>
            <span :class="overLimit ? 'text-error' : 'text-dimmed'">
              {{ t('community.connect.remaining', { count: remaining }) }}
            </span>
          </template>
        </UFormField>

        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="text-sm text-default">{{ t('community.connect.emailLabel') }}</p>
              <p class="text-xs text-dimmed">{{ t('community.connect.emailHint') }}</p>
            </div>
            <USwitch
              v-model="shareEmail"
              size="sm"
              :disabled="sending"
              :aria-label="t('community.connect.emailLabel')"
            />
          </div>
          <UInput
            v-if="shareEmail"
            v-model="email"
            type="email"
            inputmode="email"
            autocomplete="email"
            class="w-full"
            :placeholder="t('community.connect.emailPlaceholder')"
            :disabled="sending"
            :color="emailValid ? undefined : 'error'"
          />
          <p v-if="shareEmail && !emailValid" class="text-xs text-error">
            {{ t('community.connect.errors.invalidEmail') }}
          </p>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          :label="t('community.connect.cancel')"
          :disabled="sending"
          @click="open = false"
        />
        <UButton
          color="primary"
          size="sm"
          icon="i-lucide-user-round-plus"
          :label="t('community.connect.send')"
          :loading="sending"
          :disabled="!canSend"
          @click="send"
        />
      </div>
    </template>
  </UiModal>
</template>
