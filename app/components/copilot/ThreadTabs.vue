<script setup lang="ts">
// The open-conversation strip above the Copilot transcript — one tab per open thread,
// so several Copilot sessions can run side by side and you can watch any of them.
//
// A tab is a VIEW: closing one keeps the conversation in History, and a turn still in
// flight keeps streaming in the background (its tab shows a live pulse until it
// settles). Switching tabs never interrupts anything — each conversation owns its own
// session in the registry.
const copilot = useCopilot()
const { tabs } = copilot
const { t } = useI18n({ useScope: 'global' })

const stripEl = ref<HTMLElement | null>(null)

/** Keep the active tab reachable: a thread opened from History (or focused after a
 *  close) is often scrolled out of the strip. */
function revealActive() {
  nextTick(() => {
    stripEl.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}
watch(() => tabs.value.find((tab) => tab.active)?.id, revealActive)
onMounted(revealActive)
</script>

<template>
  <nav
    v-if="tabs.length"
    class="copilot-tabs flex shrink-0 items-center gap-1 border-b border-default px-2 py-1"
    :aria-label="$t('copilot.threads.label')"
  >
    <div ref="stripEl" class="copilot-tabs-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
      <UTooltip
        v-for="tab in tabs"
        :key="tab.id"
        :text="tab.title"
      >
        <div
          class="copilot-tab group/tab"
          :class="{ 'copilot-tab--active': tab.active }"
          :data-active="tab.active"
        >
          <button
            type="button"
            class="copilot-tab-open"
            :aria-current="tab.active ? 'true' : undefined"
            @click="copilot.openConversation(tab.id)"
            @auxclick.middle.prevent="copilot.closeThreadTab(tab.id)"
          >
            <span v-if="tab.running" class="relative flex size-1.5 shrink-0" :aria-label="$t('copilot.running')">
              <span class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-75" />
              <span class="relative inline-flex size-1.5 rounded-full bg-primary" />
            </span>
            <span class="copilot-tab-label">{{ tab.title }}</span>
          </button>
          <button
            type="button"
            class="copilot-tab-close"
            :aria-label="t('copilot.threads.close', { name: tab.title })"
            @click.stop="copilot.closeThreadTab(tab.id)"
          >
            <UIcon name="i-lucide-x" class="size-3" />
          </button>
        </div>
      </UTooltip>
    </div>

    <UTooltip :text="$t('copilot.newChat')">
      <button
        type="button"
        class="copilot-tab-add"
        :aria-label="$t('copilot.newChat')"
        @click="copilot.newChat()"
      >
        <UIcon name="i-lucide-plus" class="size-3.5" />
      </button>
    </UTooltip>
  </nav>
</template>

<style scoped>
/* Horizontal overflow scrolls; the scrollbar itself would eat most of a 28px strip. */
.copilot-tabs-strip {
  scrollbar-width: none;
}
.copilot-tabs-strip::-webkit-scrollbar {
  display: none;
}

/* Threads are chips, not folder tabs: the panel's own Nexow/Chat/History row
   above is already a row of tabs, and a second row of outlined tabs under it
   never met the line beneath and read as clutter. */
.copilot-tab {
  display: flex;
  align-items: center;
  max-width: 11rem;
  min-width: 0;
  flex-shrink: 0;
  gap: 0.125rem;
  border-radius: 9999px;
  padding-inline: 0.55rem 0.3rem;
  color: var(--ui-text-dimmed);
  transition: background 0.15s, color 0.15s;
}

.copilot-tab:hover {
  background: color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  color: var(--ui-text-muted);
}

.copilot-tab--active {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}

.copilot-tab-open {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 0.3rem;
  padding-block: 0.2rem;
  font-size: 11px;
  font-weight: 550;
  color: inherit;
  cursor: pointer;
}

.copilot-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Reserve the close button's width always, so hovering a tab can't reflow the strip
   and slide the next tab out from under the pointer. */
.copilot-tab-close {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  padding: 0.1rem;
  color: var(--ui-text-dimmed);
  opacity: 0;
  cursor: pointer;
  transition: opacity 0.15s, background 0.15s, color 0.15s;
}

.copilot-tab:hover .copilot-tab-close,
.copilot-tab--active .copilot-tab-close,
.copilot-tab-close:focus-visible {
  opacity: 1;
}

.copilot-tab-close:hover {
  background: color-mix(in oklch, var(--ui-text-dimmed) 22%, transparent);
  color: var(--ui-text-highlighted);
}

.copilot-tab-add {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  align-self: center;
  border-radius: 0.375rem;
  padding: 0.25rem;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.copilot-tab-add:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-default);
}

/* CRT skin: the active thread glows like the rest of the terminal chrome. */
.copilot-crt .copilot-tab--active {
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .copilot-tab,
  .copilot-tab-close,
  .copilot-tab-add {
    transition: none;
  }
}
</style>
