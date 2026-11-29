<script setup lang="ts">
// The Copilot History tab: the list of saved conversations, plus a compact usage
// summary (chats / messages / tokens + a 7-day activity sparkline) computed
// client-side from what's already loaded — no separate stats backend. Click a
// conversation to reopen it in the Chat tab; delete removes it. Backed by the
// IndexedDB/cloud store via useCopilot (conversations / openConversation / …).
import { formatTokens, totalTokens } from '~/codegen/usage'
import { assistantText, type CopilotConversation, type CopilotPart } from '~/copilot/copilotTypes'

const copilot = useCopilot()
const { conversations, activeId, isRunning } = copilot
const { t, locale } = useI18n({ useScope: 'global' })

onMounted(() => {
  void copilot.loadConversations()
})

function relTime(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 60) return t('copilot.rel.now')
  const m = Math.round(s / 60)
  if (m < 60) return t('copilot.rel.min', { n: m })
  const h = Math.round(m / 60)
  if (h < 24) return t('copilot.rel.hour', { n: h })
  return t('copilot.rel.day', { n: Math.round(h / 24) })
}

/** The last line worth showing under a title — the tail of whichever turn came
 *  last, user or assistant, so the row reads like a real chat list. */
function preview(c: CopilotConversation): string {
  const last = c.messages[c.messages.length - 1]
  if (!last) return ''
  if (last.role === 'user') {
    return last.parts?.find((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')?.text?.trim() ?? ''
  }
  return assistantText(last)
}

// ── Usage summary ────────────────────────────────────────────────────────────
const stats = computed(() => {
  const list = conversations.value
  const messages = list.reduce((sum, c) => sum + c.messages.length, 0)
  const tokens = list.reduce((sum, c) => sum + (c.usage ? totalTokens(c.usage) : 0), 0)
  return { chats: list.length, messages, tokens }
})

const statTiles = computed(() => [
  { icon: 'i-lucide-message-square', value: String(stats.value.chats), label: t('copilot.history.stats.chats') },
  { icon: 'i-lucide-messages-square', value: String(stats.value.messages), label: t('copilot.history.stats.messages') },
  { icon: 'i-lucide-zap', value: formatTokens(stats.value.tokens), label: t('copilot.history.stats.tokens') }
])

// One bar per day, message count over the last 7 days — single-series, single hue
// (the app's own --ui-primary token, same idiom as the composer's context ring),
// so no categorical palette is involved.
const DAY_MS = 86_400_000
const activity = computed(() => {
  const buckets = new Map<string, number>()
  for (const c of conversations.value) {
    for (const m of c.messages) {
      if (!m.createdAt) continue
      const key = new Date(m.createdAt).toDateString()
      buckets.set(key, (buckets.get(key) ?? 0) + 1)
    }
  }
  const dayFmt = new Intl.DateTimeFormat(locale.value, { weekday: 'short' })
  const dateFmt = new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric' })
  const now = Date.now()
  const days: { key: string, weekday: string, date: string, count: number }[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now - i * DAY_MS)
    days.push({ key: d.toDateString(), weekday: dayFmt.format(d), date: dateFmt.format(d), count: buckets.get(d.toDateString()) ?? 0 })
  }
  return days
})
const maxActivity = computed(() => Math.max(1, ...activity.value.map((d) => d.count)))
function barHeightPct(count: number): string {
  return `${count === 0 ? 6 : Math.max(10, Math.round((count / maxActivity.value) * 100))}%`
}
</script>

<template>
  <div class="panel-page-split flex h-full flex-col">
    <div class="shrink-0 px-3 py-2">
      <UButton
        icon="i-lucide-plus"
        :label="$t('copilot.newChat')"
        color="neutral"
        variant="subtle"
        size="xs"
        block
        @click="copilot.newChat()"
      />
    </div>

    <div v-if="conversations.length" class="shrink-0 space-y-2 border-b border-default px-3 pb-3">
      <div class="grid grid-cols-3 gap-1.5">
        <div
          v-for="tile in statTiles"
          :key="tile.label"
          class="flex flex-col items-center gap-0.5 rounded-md border border-default/70 bg-elevated/40 py-1.5"
        >
          <div class="flex items-center gap-1 text-highlighted">
            <UIcon :name="tile.icon" class="size-3 text-primary" />
            <span class="text-xs font-semibold tabular-nums">{{ tile.value }}</span>
          </div>
          <span class="text-[9.5px] uppercase tracking-wide text-dimmed">{{ tile.label }}</span>
        </div>
      </div>

      <div class="flex items-end gap-1" style="height: 28px">
        <UTooltip
          v-for="d in activity"
          :key="d.key"
          :text="`${d.weekday} ${d.date} · ${t('copilot.history.stats.messagesCount', { count: d.count })}`"
        >
          <div class="flex-1 rounded-t-sm bg-primary/70 transition-[height]" :style="{ height: barHeightPct(d.count) }" />
        </UTooltip>
      </div>
    </div>

    <div class="panel-page-main min-h-0 flex-1 overflow-y-auto px-2 py-2">
      <div v-if="!conversations.length" class="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
        <UIcon name="i-lucide-history" class="size-6 text-dimmed" />
        <p class="text-xs text-muted">{{ $t('copilot.historyEmpty') }}</p>
      </div>

      <ul v-else class="space-y-1">
        <li v-for="c in conversations" :key="c.id">
          <div
            class="group flex items-start gap-2 rounded-lg border px-2 py-1.5 transition-colors"
            :class="c.id === activeId ? 'border-primary/40 bg-primary/5' : 'border-transparent hover:bg-elevated'"
          >
            <div class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10">
              <UIcon name="i-lucide-terminal" class="size-3.5 text-primary" />
            </div>
            <button type="button" class="flex min-w-0 flex-1 flex-col items-start text-left" @click="copilot.openConversation(c.id)">
              <span class="w-full truncate text-sm text-highlighted">{{ c.title }}</span>
              <span v-if="preview(c)" class="w-full truncate text-[11px] text-muted">{{ preview(c) }}</span>
              <span class="mt-0.5 inline-flex items-center gap-1.5 font-mono text-[10px] text-dimmed">
                <span v-if="isRunning(c.id)" class="inline-flex items-center gap-1 text-primary">
                  <span class="relative flex size-1.5">
                    <span class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-75" />
                    <span class="relative inline-flex size-1.5 rounded-full bg-primary" />
                  </span>
                  {{ $t('copilot.running') }}
                </span>
                <span v-else>{{ relTime(c.updatedAt) }}</span>
                <span aria-hidden="true">·</span>
                <span>{{ t('copilot.history.stats.messagesCount', { count: c.messages.length }) }}</span>
              </span>
            </button>
            <UButton
              icon="i-lucide-trash-2"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              class="mt-0.5 opacity-0 transition-opacity group-hover:opacity-100"
              :aria-label="$t('copilot.deleteConversation')"
              @click.stop="copilot.deleteConversationById(c.id)"
            />
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>
