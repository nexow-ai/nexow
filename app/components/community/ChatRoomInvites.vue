<script setup lang="ts">
// Invite links for a private room, for its moderators (0210). Making one shows the link ONCE
// (only its hash is stored) with a copy button; the list below shows every link's uses and
// expiry, and revokes.
import { notify } from '~/utils/notify'
import { INVITE_EXPIRY_HOURS, INVITE_MAX_USES, inviteActive, useChatRoomInvites } from '~/composables/community/useChatRoomInvites'
import { roomInviteUrl } from '~/utils/community/roomUrl'

const props = defineProps<{ roomId: string }>()

const { t, locale } = useI18n({ useScope: 'global' })
function when(iso: string): string {
  return new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
}
const { invites, load, create, revoke } = useChatRoomInvites(props.roomId)

const expiry = ref<number>(168)
const maxUses = ref<number | null>(null)
const creating = ref(false)
const fresh = ref<string | null>(null)

onMounted(() => void load())

const expiryItems = computed(() => INVITE_EXPIRY_HOURS.map((h) => ({ label: t(`community.chat.invites.expiry.${h}`), value: h as number })))
const usesItems = computed(() => INVITE_MAX_USES.map((n) => ({ label: n === null ? t('community.chat.invites.unlimited') : t('community.chat.invites.uses', { n }), value: n })))

async function onCreate(): Promise<void> {
  creating.value = true
  try {
    const { token, error } = await create(expiry.value, maxUses.value)
    if (error || !token) {
      notify({ level: 'error', title: t(`community.chat.invites.errors.${error ?? 'failed'}`) })
      return
    }
    fresh.value = roomInviteUrl(token)
  } finally {
    creating.value = false
  }
}

async function onCopy(): Promise<void> {
  if (!fresh.value || !navigator?.clipboard) return
  await navigator.clipboard.writeText(fresh.value).catch(() => {})
  notify({ level: 'success', title: t('community.chat.invites.copied') })
}
</script>

<template>
  <section class="flex flex-col gap-2 rounded-lg bg-elevated/40 p-2.5" data-testid="room-invites">
    <p class="text-sm font-medium text-highlighted">{{ t('community.chat.invites.title') }}</p>
    <div class="flex flex-wrap items-center gap-2">
      <USelect v-model="expiry" :items="expiryItems" size="xs" class="w-28" />
      <USelect v-model="maxUses" :items="usesItems" size="xs" class="w-28" />
      <UButton size="xs" icon="i-lucide-link" :loading="creating" data-testid="room-invite-create" @click="onCreate">
        {{ t('community.chat.invites.create') }}
      </UButton>
    </div>
    <div v-if="fresh" class="flex items-center gap-2 rounded-md bg-default px-2 py-1.5 ring-1 ring-primary/40">
      <code class="min-w-0 flex-1 truncate text-[11px] text-default" data-testid="room-invite-link">{{ fresh }}</code>
      <UButton size="xs" color="primary" variant="soft" icon="i-lucide-copy" @click="onCopy">{{ t('community.chat.invites.copy') }}</UButton>
    </div>
    <p v-if="fresh" class="text-[11px] text-dimmed">{{ t('community.chat.invites.onceHint') }}</p>
    <ul v-if="invites.length" class="flex flex-col gap-1">
      <li v-for="invite in invites" :key="invite.id" class="flex items-center gap-2 text-xs">
        <UIcon :name="inviteActive(invite) ? 'i-lucide-link' : 'i-lucide-link-2-off'" class="size-3.5 shrink-0" :class="inviteActive(invite) ? 'text-primary' : 'text-dimmed'" />
        <span class="min-w-0 flex-1 truncate text-muted">
          {{ invite.maxUses === null ? t('community.chat.invites.usedCount', { n: invite.uses }) : t('community.chat.invites.usedOf', { n: invite.uses, max: invite.maxUses }) }}
          · {{ inviteActive(invite) ? t('community.chat.invites.expires', { when: when(invite.expiresAt) }) : (invite.revokedAt ? t('community.chat.invites.revoked') : t('community.chat.invites.ended')) }}
        </span>
        <UButton v-if="inviteActive(invite)" size="3xs" color="neutral" variant="ghost" @click="revoke(invite.id)">
          {{ t('community.chat.invites.revoke') }}
        </UButton>
      </li>
    </ul>
  </section>
</template>
