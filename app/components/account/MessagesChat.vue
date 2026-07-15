<script setup lang="ts">
// The 1:1 DM thread — the centrepiece of the Messages surface. Owns one
// useCommunityMessages instance for the peer and keeps it live over Realtime.
//
// Beyond plain bubbles it does the "complete DM" work: day separators,
// consecutive-message grouping, live presence in the header, a peer "typing…"
// indicator, read receipts (Sent / Delivered / Seen) under the viewer's last
// message, emoji reactions, and inline link + image rendering. Sending is gated
// by the server's asymmetric rule (you can only message people who follow you);
// when disallowed the composer is replaced by an inline hint.
import { notify } from '~/utils/notify'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityContacts'
import type { DirectMessage } from '~/composables/community/useCommunityMessages'
import { useDmPresence } from '~/composables/community/useDmPresence'

const props = defineProps<{ peer: RelationPerson, crt?: boolean }>()
const emit = defineEmits<{ back: [] }>()

const { t, locale } = useI18n()
const auth = useAuth()
const { isOnline } = useDmPresence()
const {
  messages, reactions, loading, sending, peerTyping,
  loadFor, send, toggleReaction, notifyTyping, startRealtime, stopRealtime
} = useCommunityMessages()

const REACTION_EMOJI = ['👍', '❤️', '😂', '🔥', '🙏', '😮']

const draft = ref('')
const listEl = ref<HTMLElement | null>(null)
const uid = computed(() => auth.userId.value)

const allowed = computed(() => canDm(props.peer))
const online = computed(() => isOnline(props.peer.id))
const peerPath = computed(() => (props.peer.username ? `/${props.peer.username}` : ''))

function peerName(): string {
  return props.peer.display_name || props.peer.username || t('account.messages.unnamed')
}

// ── Day + grouping ──────────────────────────────────────────────────────────
function dayKey(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}
function dayLabel(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const key = dayKey(iso)
  if (key === dayKey(now.toISOString())) return t('account.messages.today')
  const yst = new Date(now)
  yst.setDate(now.getDate() - 1)
  if (key === dayKey(yst.toISOString())) return t('account.messages.yesterday')
  return new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }).format(d)
}

const GROUP_GAP_MS = 5 * 60_000

type Row =
  | { kind: 'date', id: string, label: string }
  | { kind: 'msg', id: string, m: DirectMessage, mine: boolean, firstOfGroup: boolean, lastOfGroup: boolean }

const rows = computed<Row[]>(() => {
  const out: Row[] = []
  const list = messages.value
  let lastDay = ''
  for (let i = 0; i < list.length; i++) {
    const m = list[i]!
    const day = dayKey(m.created_at)
    if (day !== lastDay) {
      out.push({ kind: 'date', id: `d-${day}`, label: dayLabel(m.created_at) })
      lastDay = day
    }
    const prev = list[i - 1]
    const next = list[i + 1]
    const samePrev = !!prev && prev.sender_id === m.sender_id && dayKey(prev.created_at) === day
      && Date.parse(m.created_at) - Date.parse(prev.created_at) < GROUP_GAP_MS
    const sameNext = !!next && next.sender_id === m.sender_id && dayKey(next.created_at) === day
      && Date.parse(next.created_at) - Date.parse(m.created_at) < GROUP_GAP_MS
    out.push({ kind: 'msg', id: m.id, m, mine: m.sender_id === uid.value, firstOfGroup: !samePrev, lastOfGroup: !sameNext })
  }
  return out
})

// ── Read receipt on the viewer's last sent message ──────────────────────────
const lastMine = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const m = messages.value[i]!
    if (m.sender_id === uid.value) return m
  }
  return null
})
const receipt = computed<{ label: string, seen: boolean } | null>(() => {
  const m = lastMine.value
  if (!m) return null
  if (m.read_at) return { label: t('account.messages.seen', { time: relativeTime(m.read_at) }), seen: true }
  if (online.value) return { label: t('account.messages.delivered'), seen: false }
  return { label: t('account.messages.sent'), seen: false }
})

// ── Reactions ───────────────────────────────────────────────────────────────
interface ReactionChip { emoji: string, count: number, mine: boolean }
function reactionsFor(id: string): ReactionChip[] {
  const list = reactions.value[id] ?? []
  const map = new Map<string, ReactionChip>()
  for (const r of list) {
    const chip = map.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false }
    chip.count += 1
    if (r.user_id === uid.value) chip.mine = true
    map.set(r.emoji, chip)
  }
  return [...map.values()]
}
function onReact(id: string, emoji: string) {
  void toggleReaction(id, emoji)
}

// ── Inline link + image rendering ───────────────────────────────────────────
interface Segment { type: 'text' | 'link', value: string }
const URL_RE = /(https?:\/\/[^\s]+)/g
function segments(body: string): Segment[] {
  const out: Segment[] = []
  let last = 0
  for (const match of body.matchAll(URL_RE)) {
    const start = match.index ?? 0
    if (start > last) out.push({ type: 'text', value: body.slice(last, start) })
    out.push({ type: 'link', value: match[0] })
    last = start + match[0].length
  }
  if (last < body.length) out.push({ type: 'text', value: body.slice(last) })
  return out.length ? out : [{ type: 'text', value: body }]
}
function imageUrls(body: string): string[] {
  return [...body.matchAll(URL_RE)].map((m) => m[0]).filter((u) => /\.(png|jpe?g|gif|webp|avif)(\?[^\s]*)?$/i.test(u))
}

// ── Time ────────────────────────────────────────────────────────────────────
function relativeTime(value: string): string {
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
function clockTime(value: string): string {
  return new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

// ── Compose ─────────────────────────────────────────────────────────────────
function scrollToBottom() {
  nextTick(() => {
    const el = listEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

async function onSend() {
  const body = draft.value.trim()
  if (!body || sending.value) return
  draft.value = ''
  const { error } = await send(body)
  if (error) {
    draft.value = body
    notify({ level: 'error', title: t('account.messages.sendFailed') })
    return
  }
  scrollToBottom()
}

function onInput() {
  notifyTyping()
}

const statusText = computed(() => {
  if (online.value) return t('account.messages.online')
  return t('account.messages.offline')
})

onMounted(async () => {
  await loadFor(props.peer.id)
  startRealtime()
  scrollToBottom()
})

watch(() => [messages.value.length, peerTyping.value] as const, () => scrollToBottom())

onBeforeUnmount(stopRealtime)
</script>

<template>
  <div class="dm-surface flex h-full flex-col" :class="{ 'dm-crt': crt }">
    <!-- Header -->
    <div class="flex shrink-0 items-center gap-2.5 border-b border-default px-2.5 py-2">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('account.messages.back')"
        @click="emit('back')"
      />
      <div class="relative shrink-0" :class="online ? 'dm-online-ring' : ''">
        <component :is="peerPath ? 'NuxtLink' : 'div'" :to="peerPath || undefined" class="block rounded-full">
          <UAvatar :src="peer.avatar_url ?? undefined" :alt="peerName()" size="sm" />
        </component>
        <span
          v-if="online"
          class="dm-online-dot pointer-events-none absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-default"
        />
      </div>
      <div class="min-w-0 flex-1 leading-tight">
        <component
          :is="peerPath ? 'NuxtLink' : 'span'"
          :to="peerPath || undefined"
          class="block truncate text-sm font-semibold text-highlighted hover:underline"
        >
          {{ peerName() }}
        </component>
        <span
          class="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wide"
          :class="online ? 'text-success' : 'text-dimmed'"
        >
          <span v-if="online" class="size-1.5 rounded-full dm-online-dot" />
          {{ statusText }}
        </span>
      </div>
      <NuxtLink v-if="peerPath" :to="peerPath" class="shrink-0">
        <UButton icon="i-lucide-user" color="neutral" variant="ghost" size="xs" square :aria-label="t('account.messages.viewProfile')" />
      </NuxtLink>
    </div>

    <!-- Messages -->
    <div ref="listEl" class="dm-scanlines relative min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
      <div class="relative z-[2]">
        <p v-if="crt" class="dm-boot mb-2 font-mono text-[10px] text-dimmed">
          {{ t('account.messages.secureChannel') }}
        </p>

        <div v-if="loading && !messages.length" class="flex justify-center py-6">
          <UIcon name="i-lucide-loader-circle" class="dm-glow size-5 animate-spin text-primary" />
        </div>

        <div v-else-if="!messages.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
          <UIcon name="i-lucide-message-circle" class="dm-glow size-8 text-primary" />
          <p class="text-sm text-muted">{{ t('account.messages.empty') }}</p>
        </div>

        <ul v-else class="flex flex-col gap-0.5">
          <template v-for="row in rows" :key="row.id">
            <!-- Day separator -->
            <li v-if="row.kind === 'date'" class="my-2 flex items-center gap-2">
              <span class="h-px flex-1 bg-border" />
              <span class="dm-divider shrink-0">{{ row.label }}</span>
              <span class="h-px flex-1 bg-border" />
            </li>

            <!-- Message -->
            <li
              v-else
              class="group/msg flex items-end gap-1.5"
              :class="[row.mine ? 'justify-end' : 'justify-start', row.firstOfGroup ? 'mt-1.5' : '']"
            >
              <!-- Peer avatar rail (only on the last of a group) -->
              <div v-if="!row.mine" class="w-6 shrink-0 self-end">
                <UAvatar
                  v-if="row.lastOfGroup"
                  :src="peer.avatar_url ?? undefined"
                  :alt="peerName()"
                  size="3xs"
                />
              </div>

              <div class="relative flex max-w-[80%] flex-col" :class="row.mine ? 'items-end' : 'items-start'">
                <!-- Reaction quick-bar (hover) -->
                <div
                  class="absolute -top-6 z-10 flex items-center gap-0.5 rounded-full border border-default bg-default/95 px-1 py-0.5 opacity-0 shadow-sm backdrop-blur transition group-hover/msg:opacity-100"
                  :class="row.mine ? 'right-0' : 'left-0'"
                >
                  <button
                    v-for="e in REACTION_EMOJI"
                    :key="e"
                    type="button"
                    class="rounded-full px-0.5 text-sm leading-none transition hover:scale-125"
                    :aria-label="t('account.messages.react', { emoji: e })"
                    @click="onReact(row.m.id, e)"
                  >{{ e }}</button>
                </div>

                <div class="dm-bubble dm-bubble-in" :class="row.mine ? 'dm-bubble-me' : 'dm-bubble-them'">
                  <p class="whitespace-pre-wrap">
                    <template v-for="(seg, i) in segments(row.m.body)" :key="i">
                      <a
                        v-if="seg.type === 'link'"
                        :href="seg.value"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="underline decoration-current/40 underline-offset-2 hover:decoration-current"
                      >{{ seg.value }}</a>
                      <template v-else>{{ seg.value }}</template>
                    </template>
                  </p>
                  <a
                    v-for="img in imageUrls(row.m.body)"
                    :key="img"
                    :href="img"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="mt-1.5 block overflow-hidden rounded-lg border border-current/10"
                  >
                    <img :src="img" alt="" class="max-h-52 w-full object-cover" loading="lazy">
                  </a>
                </div>

                <!-- Reaction chips -->
                <div v-if="reactionsFor(row.m.id).length" class="mt-0.5 flex flex-wrap gap-0.5" :class="row.mine ? 'justify-end' : ''">
                  <button
                    v-for="chip in reactionsFor(row.m.id)"
                    :key="chip.emoji"
                    type="button"
                    class="flex items-center gap-0.5 rounded-full border px-1.5 py-px text-[11px] leading-tight transition"
                    :class="chip.mine ? 'border-primary/60 bg-primary/10 text-primary' : 'border-default bg-elevated text-muted hover:text-default'"
                    @click="onReact(row.m.id, chip.emoji)"
                  >
                    <span>{{ chip.emoji }}</span>
                    <span class="tabular-nums">{{ chip.count }}</span>
                  </button>
                </div>

                <!-- Timestamp on the last of a group -->
                <span
                  v-if="row.lastOfGroup"
                  class="mt-0.5 font-mono text-[9.5px] tabular-nums text-dimmed"
                >{{ clockTime(row.m.created_at) }}</span>
              </div>
            </li>
          </template>

          <!-- Read receipt -->
          <li v-if="receipt" class="mt-0.5 flex justify-end pr-1">
            <span class="flex items-center gap-0.5 font-mono text-[9.5px] uppercase tracking-wide" :class="receipt.seen ? 'text-primary' : 'text-dimmed'">
              <UIcon :name="receipt.seen ? 'i-lucide-check-check' : 'i-lucide-check'" class="size-3" />
              {{ receipt.label }}
            </span>
          </li>

          <!-- Typing indicator -->
          <li v-if="peerTyping" class="mt-1 flex items-end gap-1.5">
            <div class="w-6 shrink-0 self-end">
              <UAvatar :src="peer.avatar_url ?? undefined" :alt="peerName()" size="3xs" />
            </div>
            <div class="dm-bubble dm-bubble-them flex items-center gap-1 text-muted">
              <span class="dm-typing-dot" />
              <span class="dm-typing-dot" />
              <span class="dm-typing-dot" />
            </div>
          </li>
        </ul>
      </div>
    </div>

    <!-- Composer -->
    <div class="relative z-[2] shrink-0 border-t border-default p-2">
      <p v-if="!allowed" class="flex items-center gap-1.5 px-1 py-1 text-[11px] text-dimmed">
        <UIcon name="i-lucide-lock" class="size-3 shrink-0" />
        {{ t('account.messages.needsMutual', { name: peerName() }) }}
      </p>
      <div v-else class="flex items-end gap-1.5">
        <UTextarea
          v-model="draft"
          :rows="1"
          autoresize
          :maxrows="4"
          size="sm"
          class="min-w-0 flex-1"
          :disabled="sending"
          :placeholder="t('account.messages.placeholder')"
          @update:model-value="onInput"
          @keydown.enter.exact.prevent="onSend"
        />
        <UButton
          icon="i-lucide-send"
          color="primary"
          size="sm"
          square
          class="dm-glow"
          :loading="sending"
          :disabled="!draft.trim()"
          :aria-label="t('account.messages.send')"
          @click="onSend"
        />
      </div>
    </div>
  </div>
</template>
