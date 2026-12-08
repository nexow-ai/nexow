<script setup lang="ts">
// Where an invite link lands (?community=chat&invite=<token>, 0210): what the link opens —
// the room's card and who invited you — and Join. A link that can't be used says why
// (expired, revoked, used up, the room is full, you're banned); one for a room you're already
// in just opens it.
import { useChatRoomInvites, type InvitePreview } from '~/composables/community/useChatRoomInvites'

const props = defineProps<{ token: string }>()
const emit = defineEmits<{ joined: [roomId: string], close: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { preview, redeem } = useChatRoomInvites()
const info = ref<InvitePreview | null>(null)
const joining = ref(false)
const error = ref<string | null>(null)

onMounted(async () => {
  info.value = await preview(props.token)
})

async function onJoin(): Promise<void> {
  if (info.value?.status === 'member' && info.value.roomId) {
    emit('joined', info.value.roomId)
    return
  }
  joining.value = true
  error.value = null
  try {
    const { roomId, error: err } = await redeem(props.token)
    if (roomId) emit('joined', roomId)
    else error.value = err ?? 'failed'
  } finally {
    joining.value = false
  }
}
</script>

<template>
  <UiModal :open="true" :title="t('community.chat.invites.landingTitle')" @update:open="(v: boolean) => { if (!v) emit('close') }">
    <template #body>
      <div class="flex flex-col items-center gap-3 text-center" data-testid="room-invite-card">
        <template v-if="!info">
          <USkeleton class="size-20 rounded-2xl" />
          <UiLoadingSkeleton :rows="2" class="items-center" />
        </template>
        <template v-else-if="info.status === 'ok' || info.status === 'member' || info.status === 'full'">
          <div class="relative size-20 overflow-hidden rounded-2xl bg-elevated ring-1 ring-default">
            <video v-if="info.coverKind === 'video' && info.coverUrl" :src="info.coverUrl" muted playsinline class="size-full object-cover" />
            <img v-else-if="info.coverUrl" :src="info.coverUrl" alt="" class="size-full object-cover">
            <UIcon v-else name="i-lucide-lock" class="absolute inset-0 m-auto size-8 text-dimmed" />
          </div>
          <div>
            <p class="text-base font-semibold text-highlighted">{{ info.title }}</p>
            <p v-if="info.description" class="mt-0.5 line-clamp-2 text-xs text-muted">{{ info.description }}</p>
            <p class="mt-1 text-[11px] text-dimmed">
              <template v-if="info.inviterName">{{ t('community.chat.invites.invitedBy', { name: info.inviterName }) }} · </template>
              {{ t('community.chat.thread.memberCount', { n: info.memberCount ?? 0 }) }}
            </p>
          </div>
          <p v-if="error" class="text-xs text-error" role="alert">{{ t(`community.chat.invites.status.${error}`) }}</p>
          <p v-else-if="info.status === 'full'" class="text-xs text-warning">{{ t('community.chat.invites.status.full') }}</p>
          <p v-if="!auth.userId.value" class="text-xs text-muted">{{ t('community.chat.invites.signInToJoin') }}</p>
          <UButton
            v-else
            color="primary"
            :loading="joining"
            :disabled="info.status === 'full'"
            data-testid="room-invite-join"
            @click="onJoin"
          >
            {{ info.status === 'member' ? t('community.chat.directory.open') : t('community.chat.directory.join') }}
          </UButton>
        </template>
        <template v-else>
          <UIcon name="i-lucide-link-2-off" class="size-8 text-dimmed" />
          <p class="text-sm text-default">{{ t(`community.chat.invites.status.${info.status}`) }}</p>
          <UButton color="neutral" variant="soft" @click="emit('close')">{{ t('community.chat.mod.dismiss') }}</UButton>
        </template>
      </div>
    </template>
  </UiModal>
</template>
