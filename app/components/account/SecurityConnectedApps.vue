<script setup lang="ts">
// Settings → Security → Connected apps: the apps (Claude, other MCP clients) the
// user let into their account through /docs/oauth/consent, and the one control that
// matters — disconnect.
//
// The grants are Supabase Auth's (its OAuth 2.1 server keeps them); revoking one
// deletes that client's refresh tokens and ends its sessions, so the app has to
// ask for consent again. While the OAuth server is switched off for the project
// the list call fails with feature_disabled — the card then renders nothing rather
// than an error about a feature nobody can use yet.
import type { OAuthGrant } from '@supabase/supabase-js'
import { notify } from '~/utils/notify'

const { t, locale } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient()

const grants = ref<OAuthGrant[]>([])
const available = ref(false)
const failed = ref(false)
const revoking = ref<string | null>(null)

function grantedOn(iso: string): string {
  try {
    return new Intl.DateTimeFormat(String(locale.value), { dateStyle: 'medium' }).format(new Date(iso))
  } catch {
    return iso
  }
}

async function load() {
  failed.value = false
  try {
    const { data, error } = await supabase.auth.oauth.listGrants()
    if (error) {
      const code = (error as { code?: string, status?: number }).code
      const status = (error as { status?: number }).status
      available.value = !(code === 'feature_disabled' || status === 404)
      failed.value = available.value
      return
    }
    available.value = true
    grants.value = data ?? []
  } catch {
    failed.value = true
  }
}

async function disconnect(grant: OAuthGrant) {
  if (revoking.value) return
  revoking.value = grant.client.id
  try {
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId: grant.client.id })
    if (error) throw error
    grants.value = grants.value.filter(g => g.client.id !== grant.client.id)
    notify({ level: 'success', title: t('account.connectedApps.disconnected', { name: grant.client.name || grant.client.id }) })
  } catch {
    notify({ level: 'error', title: t('account.connectedApps.disconnectFailed') })
  } finally {
    revoking.value = null
  }
}

onMounted(load)
defineExpose({ load })
</script>

<template>
  <div v-if="available" class="flex flex-col gap-3 rounded-xl border border-default bg-elevated/30 p-4">
    <div class="flex items-start gap-3">
      <div class="grid size-9 shrink-0 place-items-center rounded-lg bg-elevated text-muted">
        <UIcon name="i-lucide-plug" class="size-[18px]" />
      </div>
      <div class="min-w-0 flex-1">
        <p class="text-sm font-medium text-highlighted">{{ t('account.connectedApps.title') }}</p>
        <p class="mt-0.5 text-sm leading-snug text-muted">{{ t('account.connectedApps.intro') }}</p>
      </div>
    </div>
    <p v-if="failed" class="text-xs text-error">{{ t('account.connectedApps.loadFailed') }}</p>
    <p v-else-if="!grants.length" class="text-xs text-dimmed">{{ t('account.connectedApps.empty') }}</p>
    <ul v-else class="flex flex-col gap-1.5">
      <li v-for="grant in grants" :key="grant.client.id" class="flex items-center gap-2 rounded-md border border-default bg-default/40 p-2">
        <img v-if="grant.client.logo_uri" :src="grant.client.logo_uri" alt="" class="size-6 rounded object-cover">
        <UIcon v-else name="i-lucide-app-window" class="size-5 text-muted" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium text-highlighted">{{ grant.client.name || grant.client.id }}</p>
          <p class="text-xs text-dimmed">{{ t('account.connectedApps.grantedOn', { date: grantedOn(grant.granted_at) }) }}</p>
        </div>
        <UButton size="xs" color="error" variant="soft" :loading="revoking === grant.client.id" :disabled="!!revoking" @click="disconnect(grant)">
          {{ t('account.connectedApps.disconnect') }}
        </UButton>
      </li>
    </ul>
    <!-- Add one: Cursor / VS Code open on their install prompt, terminal agents get their
         command copied. Each lands in the list above once it signs in. -->
    <div class="flex flex-col gap-1.5 border-t border-default pt-2.5">
      <p class="text-sm font-medium text-highlighted">{{ t('account.connectAgent.title') }}</p>
      <McpConnectList />
    </div>
  </div>
</template>
