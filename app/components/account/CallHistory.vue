<script setup lang="ts">
// Account → Messages → call history: one row per finished call (newest first) from
// /api/calls/history (RLS: only calls you were on). Shows direction, who, outcome, duration,
// whether Kwami sat in, and Kwami's summary + action items when there are any. Same list
// pattern as BillingHistory.
import { getCallHistory } from '~/community/calls/callApi'
import { useCall } from '~/composables/community/useCall'
import { useCommunityFriends, type RelationPerson } from '~/composables/community/useCommunityFriends'

interface HistoryCall {
  id: string
  kind: 'dm' | 'group'
  peer_id: string | null
  group_id: string | null
  initiator_id: string
  media: 'audio' | 'video'
  status: 'ended' | 'missed' | 'declined' | 'cancelled'
  started_at: string
  answered_at: string | null
  ended_at: string | null
  kwami_mode: string
  call_participants: { user_id: string, state: string }[]
  call_summaries: { summary: string, action_items: unknown }[] | { summary: string, action_items: unknown } | null
}

const emit = defineEmits<{ open: [person: RelationPerson] }>()
const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const call = useCall()
const friends = useCommunityFriends()

const calls = ref<HistoryCall[]>([])
const names = ref<Record<string, { name: string, avatarUrl: string | null }>>({})
const loaded = ref(false)
const hasMore = ref(false)
const open = ref<string | null>(null)

async function load(more = false): Promise<void> {
  try {
    const before = more ? calls.value[calls.value.length - 1]?.started_at : undefined
    const data = await getCallHistory<HistoryCall>(before)
    calls.value = more ? [...calls.value, ...data.calls] : data.calls
    hasMore.value = data.hasMore
    await resolveNames(data.calls)
  } catch {
    // 401 / calls off → stay empty.
  } finally {
    loaded.value = true
  }
}

async function resolveNames(rows: HistoryCall[]): Promise<void> {
  const ids = new Set<string>()
  for (const c of rows) for (const p of c.call_participants) if (p.user_id !== auth.userId.value) ids.add(p.user_id)
  const todo = [...ids].filter((id) => !names.value[id])
  if (!todo.length) return
  const { data } = await useSupabaseClient().from('profiles').select('id, display_name, username, avatar_url').in('id', todo)
  const next = { ...names.value }
  for (const p of (data ?? []) as { id: string, display_name: string | null, username: string | null, avatar_url: string | null }[]) {
    next[p.id] = { name: p.display_name || p.username || t('account.messages.unnamed'), avatarUrl: p.avatar_url }
  }
  names.value = next
}

onMounted(() => { void load() })

function others(c: HistoryCall): string[] {
  return c.call_participants.filter((p) => p.user_id !== auth.userId.value).map((p) => names.value[p.user_id]?.name ?? t('account.messages.unnamed'))
}
function title(c: HistoryCall): string {
  return c.kind === 'group' ? t('account.messages.calls.history.group') : (others(c)[0] ?? t('account.messages.unnamed'))
}
function outcome(c: HistoryCall): string {
  return t(`account.messages.calls.history.${c.status}`)
}
function direction(c: HistoryCall): string {
  return t(c.initiator_id === auth.userId.value ? 'account.messages.calls.history.outgoing' : 'account.messages.calls.history.incoming')
}
function icon(c: HistoryCall): string {
  if (c.status === 'missed') return 'i-lucide-phone-missed'
  if (c.status === 'declined' || c.status === 'cancelled') return 'i-lucide-phone-off'
  if (c.media === 'video') return 'i-lucide-video'
  return c.initiator_id === auth.userId.value ? 'i-lucide-phone-outgoing' : 'i-lucide-phone-incoming'
}
function duration(c: HistoryCall): string {
  if (!c.answered_at || !c.ended_at) return ''
  const s = Math.max(0, Math.round((Date.parse(c.ended_at) - Date.parse(c.answered_at)) / 1000))
  return t('account.messages.calls.history.duration', { m: Math.floor(s / 60), s: s % 60 })
}
function when(iso: string): string {
  return new Date(iso).toLocaleString(locale.value, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
function summaryOf(c: HistoryCall): { summary: string, items: string[] } | null {
  const s = Array.isArray(c.call_summaries) ? c.call_summaries[0] : c.call_summaries
  if (!s) return null
  return { summary: s.summary, items: Array.isArray(s.action_items) ? (s.action_items as unknown[]).map(String) : [] }
}

function callBack(c: HistoryCall): void {
  if (call.busy.value) return
  if (c.kind === 'group' && c.group_id) {
    void call.start({ groupId: c.group_id }, c.media)
    return
  }
  const peerId = c.call_participants.find((p) => p.user_id !== auth.userId.value)?.user_id
  if (!peerId) return
  const n = names.value[peerId]
  void call.start({ peerId }, c.media, [{ id: peerId, name: n?.name ?? '', avatarUrl: n?.avatarUrl ?? null }])
}
function openChat(c: HistoryCall): void {
  const id = c.call_participants.find((p) => p.user_id !== auth.userId.value)?.user_id
  const person = [...friends.friends.value, ...friends.followers.value, ...friends.following.value].find((p) => p.id === id)
  if (person) emit('open', person)
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
    <p v-if="loaded && !calls.length" class="rounded-xl border border-default p-4 text-center text-xs text-dimmed">
      {{ t('account.messages.calls.history.empty') }}
    </p>

    <div v-for="c in calls" :key="c.id" class="rounded-xl border border-default bg-elevated/50 p-2.5" :data-testid="`call-${c.id}`">
      <div class="flex items-center gap-2.5">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" :class="c.status === 'missed' ? '!bg-error/10 !text-error' : ''">
          <UIcon :name="icon(c)" class="size-4" />
        </span>
        <button type="button" class="min-w-0 flex-1 text-left" @click="c.kind === 'dm' ? openChat(c) : undefined">
          <div class="truncate text-xs font-semibold text-highlighted">{{ title(c) }}</div>
          <div class="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10px] text-dimmed">
            <span>{{ direction(c) }} · {{ outcome(c) }}</span>
            <span v-if="duration(c)">· {{ duration(c) }}</span>
            <span>· {{ when(c.started_at) }}</span>
            <span v-if="c.kwami_mode !== 'off'" class="inline-flex items-center gap-0.5 text-primary">
              <UIcon name="i-lucide-bot" class="size-2.5" />{{ t('account.messages.calls.history.withKwami') }}
            </span>
          </div>
        </button>
        <UButton v-if="summaryOf(c)" icon="i-lucide-file-text" color="neutral" variant="ghost" size="xs" square :aria-label="t('account.messages.calls.history.summary')" @click="open = open === c.id ? null : c.id" />
        <UButton icon="i-lucide-phone" color="neutral" variant="ghost" size="xs" square :disabled="call.busy.value" :aria-label="t('account.messages.calls.history.callBack')" @click="callBack(c)" />
      </div>
      <div v-if="open === c.id && summaryOf(c)" class="mt-2 rounded-lg bg-default p-2 text-xs">
        <p class="whitespace-pre-wrap text-toned">{{ summaryOf(c)!.summary }}</p>
        <template v-if="summaryOf(c)!.items.length">
          <div class="mt-2 font-semibold text-highlighted">{{ t('account.messages.calls.history.actionItems') }}</div>
          <ul class="ml-4 list-disc text-toned">
            <li v-for="(item, i) in summaryOf(c)!.items" :key="i">{{ item }}</li>
          </ul>
        </template>
      </div>
    </div>

    <UButton v-if="hasMore" color="neutral" variant="subtle" size="xs" class="self-center" @click="load(true)">
      {{ t('account.messages.calls.history.loadMore') }}
    </UButton>
  </div>
</template>
