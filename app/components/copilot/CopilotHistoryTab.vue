<script setup lang="ts">
// The Copilot History tab: the list of saved conversations. Click one to reopen it
// in the Chat tab; delete removes it. "New chat" starts a fresh thread. Backed by
// the IndexedDB store via useCopilot (conversations / openConversation / …).
const copilot = useCopilot()
const { conversations, activeId, isRunning } = copilot
const { t } = useI18n({ useScope: 'global' })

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
</script>

<template>
  <div class="flex h-full flex-col">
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

    <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      <div v-if="!conversations.length" class="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
        <UIcon name="i-lucide-history" class="size-6 text-dimmed" />
        <p class="text-xs text-muted">{{ $t('copilot.historyEmpty') }}</p>
      </div>

      <ul v-else class="space-y-1">
        <li v-for="c in conversations" :key="c.id">
          <div
            class="group flex items-center gap-2 rounded-md border px-2 py-1.5 transition-colors"
            :class="c.id === activeId ? 'border-primary/40 bg-primary/5' : 'border-transparent hover:bg-elevated'"
          >
            <button type="button" class="flex min-w-0 flex-1 flex-col items-start text-left" @click="copilot.openConversation(c.id)">
              <span class="w-full truncate text-sm text-highlighted">{{ c.title }}</span>
              <span v-if="isRunning(c.id)" class="inline-flex items-center gap-1 font-mono text-[10px] text-primary">
                <span class="relative flex size-1.5">
                  <span class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-75" />
                  <span class="relative inline-flex size-1.5 rounded-full bg-primary" />
                </span>
                {{ $t('copilot.running') }}
              </span>
              <span v-else class="font-mono text-[10px] text-dimmed">{{ relTime(c.updatedAt) }}</span>
            </button>
            <UButton
              icon="i-lucide-trash-2"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              class="opacity-0 transition-opacity group-hover:opacity-100"
              :aria-label="$t('copilot.deleteConversation')"
              @click.stop="copilot.deleteConversationById(c.id)"
            />
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>
