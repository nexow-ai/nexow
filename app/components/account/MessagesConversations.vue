<script setup lang="ts">
// The DM inbox: recent 1:1 threads, newest first, with the peer's avatar + live
// online dot, a last-message preview ("You: …" when the viewer sent it), a
// relative timestamp and an unread pill. Rows emit `open` with the peer; the
// Messages tab resolves that to a full relation (for the send-permission rule)
// and opens the thread.
import type { Conversation } from '~/composables/community/useDirectConversations'
import { useDirectConversations } from '~/composables/community/useDirectConversations'
import { useDmPresence } from '~/composables/community/useDmPresence'

const emit = defineEmits<{ open: [peer: Conversation['peer']] }>()

const { t, locale } = useI18n()
const { conversations, loading } = useDirectConversations()
const { unreadByPeer } = useCommunityContacts()
const { isOnline } = useDmPresence()

function peerName(c: Conversation): string {
  return c.peer.display_name || c.peer.username || t('account.messages.unnamed')
}

function preview(c: Conversation): string {
  const body = (c.lastMessageBody ?? '').replace(/\s+/g, ' ').trim()
  if (!body) return t('account.messages.noPreview')
  return c.lastMessageMine ? t('account.messages.youPrefix', { text: body }) : body
}

function relativeTime(value: string | null): string {
  if (!value) return ''
  const then = Date.parse(value)
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('account.messages.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(then).toLocaleDateString(locale.value)
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto">
    <div v-if="loading && !conversations.length" class="flex justify-center py-8">
      <UIcon name="i-lucide-loader-circle" class="dm-glow size-5 animate-spin text-primary" />
    </div>

    <div v-else-if="!conversations.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-messages-square" class="dm-glow size-8 text-primary" />
      <p class="text-sm text-muted">{{ t('account.messages.emptyConversations') }}</p>
      <p class="max-w-52 text-xs text-dimmed">{{ t('account.messages.emptyConversationsHint') }}</p>
    </div>

    <ul v-else class="flex flex-col">
      <li v-for="c in conversations" :key="c.id">
        <button
          type="button"
          class="flex w-full items-center gap-2.5 border-b border-default border-l-2 px-3 py-2.5 text-left transition hover:bg-elevated/60"
          :class="unreadByPeer[c.peer.id] ? 'border-l-primary bg-primary/[0.04]' : 'border-l-transparent'"
          @click="emit('open', c.peer)"
        >
          <div class="relative shrink-0" :class="isOnline(c.peer.id) ? 'dm-online-ring' : ''">
            <UAvatar :src="c.peer.avatar_url ?? undefined" :alt="peerName(c)" size="sm" />
            <span
              v-if="isOnline(c.peer.id)"
              class="dm-online-dot pointer-events-none absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-default"
            />
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span
                class="min-w-0 flex-1 truncate text-sm"
                :class="unreadByPeer[c.peer.id] ? 'font-semibold text-highlighted' : 'font-medium text-default'"
              >{{ peerName(c) }}</span>
              <span class="shrink-0 font-mono text-[10px] tabular-nums text-dimmed">{{ relativeTime(c.lastMessageAt) }}</span>
            </div>
            <div class="flex items-center gap-2">
              <span
                class="min-w-0 flex-1 truncate text-xs"
                :class="unreadByPeer[c.peer.id] ? 'text-muted' : 'text-dimmed'"
              >{{ preview(c) }}</span>
              <span
                v-if="unreadByPeer[c.peer.id]"
                class="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold tabular-nums text-inverted"
              >{{ unreadByPeer[c.peer.id] }}</span>
            </div>
          </div>
        </button>
      </li>
    </ul>
  </div>
</template>
