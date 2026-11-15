<script setup lang="ts">
// The Copilot panel's "Connect an AI agent" button: a popover over McpConnectList, so Claude
// Code, Codex, Cursor and the rest can be pointed at this account's Nexow MCP from where people
// already talk to an AI. The same list lives in Account → Security → Connected apps, next to the
// grants it creates.
const { t } = useI18n({ useScope: 'global' })
const open = ref(false)
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: 'bottom', align: 'end', sideOffset: 6 }" :ui="{ content: 'w-80 p-3' }">
    <UTooltip :text="t('account.connectAgent.title')">
      <UButton
        icon="i-lucide-plug"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('account.connectAgent.title')"
        data-testid="mcp-connect-button"
      />
    </UTooltip>
    <template #content>
      <div class="flex flex-col gap-2">
        <div>
          <p class="text-sm font-medium text-highlighted">{{ t('account.connectAgent.title') }}</p>
          <p class="mt-0.5 text-[11px] leading-relaxed text-dimmed">{{ t('account.connectAgent.intro') }}</p>
        </div>
        <McpConnectList compact @done="open = false" />
      </div>
    </template>
  </UPopover>
</template>
