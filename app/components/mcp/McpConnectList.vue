<script setup lang="ts">
// One row per AI agent that can work with this Nexow account over MCP (~/utils/security/
// mcpClients): Cursor and VS Code open straight onto their install prompt, the terminal agents
// get their one command copied, and claude.ai / ChatGPT get the URL copied plus their connector
// settings opened. Each agent then signs in through /docs/oauth/consent, and shows up under
// Account → Security → Connected apps, where it can be disconnected.
//
// Used by that Connected apps card and by the Copilot panel's header (McpConnectButton).
import { mcpClients, mcpServerName, mcpServerUrl, type McpClient } from '~/utils/security/mcpClients'
import { notify } from '~/utils/notify'

const props = withDefaults(defineProps<{
  /** Tighter rows for a popover. */
  compact?: boolean
}>(), { compact: false })

const emit = defineEmits<{
  /** A row did its thing (a popover closes on it). */
  done: [id: McpClient['id'] | 'url']
}>()

const { t } = useI18n({ useScope: 'global' })

// The page's own origin: production, a preview deploy and localhost each connect to themselves.
const origin = import.meta.client ? window.location.origin : ''
const url = computed(() => mcpServerUrl(origin))
const serverName = computed(() => mcpServerName(origin))
const clients = computed(() => mcpClients(origin))

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

function hint(client: McpClient): string {
  return t(`account.connectAgent.hints.${client.id}`, { name: serverName.value })
}

function actionLabel(client: McpClient): string {
  if (client.action.kind === 'open') return t('account.connectAgent.open')
  if (client.action.kind === 'command') return t('account.connectAgent.copyCommand')
  return t('account.connectAgent.add')
}

function actionIcon(client: McpClient): string {
  if (client.action.kind === 'open') return 'i-lucide-external-link'
  if (client.action.kind === 'command') return 'i-lucide-terminal'
  return 'i-lucide-plus'
}

async function run(client: McpClient) {
  const action = client.action
  if (action.kind === 'open') {
    // The button IS the link (its href is the cursor: / vscode: deep link), so the browser
    // hands off to the app on the click itself and the page stays put. Nothing reports back
    // when the app isn't installed, so the toast says what to do then.
    notify({
      level: 'info',
      title: t('account.connectAgent.opening', { name: client.name }),
      description: t('account.connectAgent.openingHint')
    })
  } else if (action.kind === 'command') {
    const ok = await copy(action.command)
    notify(ok
      ? { level: 'success', title: t('account.connectAgent.commandCopied'), description: hint(client) }
      : { level: 'error', title: t('account.connectAgent.copyFailed') })
  } else {
    const ok = await copy(url.value)
    window.open(action.href, '_blank', 'noopener')
    notify(ok
      ? { level: 'success', title: t('account.connectAgent.urlCopied'), description: hint(client) }
      : { level: 'error', title: t('account.connectAgent.copyFailed') })
  }
  emit('done', client.id)
}

async function copyUrl() {
  const ok = await copy(url.value)
  notify(ok
    ? { level: 'success', title: t('account.connectAgent.urlCopied') }
    : { level: 'error', title: t('account.connectAgent.copyFailed') })
  emit('done', 'url')
}
</script>

<template>
  <div class="flex flex-col gap-1.5" data-testid="mcp-connect-list">
    <ul class="flex flex-col" :class="props.compact ? 'gap-0.5' : 'gap-1'">
      <li
        v-for="client in clients"
        :key="client.id"
        class="flex items-center gap-2 rounded-md"
        :class="props.compact ? 'px-1.5 py-1 hover:bg-elevated/60' : 'border border-default bg-default/40 p-2'"
        :data-client="client.id"
      >
        <UIcon :name="client.icon" class="size-4 shrink-0 text-highlighted" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-xs font-medium text-highlighted">{{ client.name }}</p>
          <p v-if="!props.compact" class="truncate text-[11px] text-dimmed">{{ hint(client) }}</p>
        </div>
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :icon="actionIcon(client)"
          :aria-label="`${actionLabel(client)} · ${client.name}`"
          v-bind="client.action.kind === 'open' ? { to: client.action.href, external: true } : {}"
          @click="run(client)"
        >
          {{ actionLabel(client) }}
        </UButton>
      </li>
    </ul>
    <div class="flex items-center gap-2 rounded-md px-1.5 py-1">
      <UIcon name="i-lucide-link" class="size-3.5 shrink-0 text-muted" />
      <code class="min-w-0 flex-1 truncate text-[11px] text-muted" :title="url">{{ url }}</code>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-copy"
        :aria-label="t('account.connectAgent.copyUrl')"
        @click="copyUrl"
      >
        {{ t('account.connectAgent.copyUrl') }}
      </UButton>
    </div>
  </div>
</template>
