<script setup lang="ts">
// The backend half of the chat's result card. Its own component so that only a widget that
// has a backend pays for the realtime channel and the status read.
//
// Read from the deployment row, so a reload, another device or a background build all show the
// same thing. The attempt covers only what comes before a row: a deploy on its way, or a
// refusal that never reached one.
import { heldJobName } from '~/widgets/apps/manifest'
import { backendRunIssueLine, backendRunIssues } from '~/widgets/apps/runIssues'
import { computed, onMounted, ref, watch } from 'vue'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'

const props = defineProps<{
  widgetId: string
  lineageId: string
  versionId?: string
  username?: string | null
}>()
const emit = defineEmits<{ send: [text: string] }>()

const { t } = useI18n({ useScope: 'global' })
const app = useWidgetApp(() => props.widgetId, () => props.lineageId, { live: true })
const { attempts } = useWidgetDeployAttempts()
const attempt = computed(() => attempts.value[props.widgetId] ?? null)

onMounted(() => { void app.load() })
watch(() => props.versionId, () => { void app.load() })
watch(() => attempt.value?.state, (state, was) => {
  if (was === 'deploying' && state !== 'deploying') void app.load()
})

const own = computed(() => app.own.value)
const refusal = computed(() => (attempt.value?.state === 'refused' ? attempt.value : null))
const backendState = computed<'off' | 'deploying' | 'live' | 'failed' | 'none'>(() => {
  if (refusal.value) return 'failed'
  if (app.engine.value === 'off' && !own.value) return 'off'
  if (attempt.value?.state === 'deploying' || own.value?.status === 'deploying') return 'deploying'
  if (own.value?.status === 'failed') return 'failed'
  if (own.value?.status === 'active') return 'live'
  return 'none'
})
const backendError = computed(() => refusal.value?.message ?? (own.value?.status === 'failed' ? own.value.status_error : null) ?? null)
const missingSecrets = computed(() => app.secrets.value.filter((s) => !s.set).map((s) => s.name))
const heldJobs = computed(() => app.jobs.value.filter((j) => j.pause_reason === 'approval').map((j) => heldJobName(j.name, own.value?.manifest)))
const heldRoutes = computed(() => Object.keys(own.value?.manifest?.heldRoutes ?? {}))

const publicRoutes = computed(() => {
  const m = own.value?.manifest
  const slug = own.value?.slug ?? m?.slug
  if (!m || !slug || !props.username) return []
  return Object.entries(m.api ?? {})
    .filter(([, route]) => route.auth === 'public')
    .map(([name, route]) => ({ name, method: route.method, url: `/${props.username}/apps/${slug}/${name}` }))
    .slice(0, 4)
})
/** A public route with no username has no URL at all, which the owner should hear about. */
const needsUsername = computed(() => {
  const open = Object.values(own.value?.manifest?.api ?? {}).some((route) => route.auth === 'public')
  return backendState.value === 'live' && open && !props.username
})

// Reported, never repaired from: a route may legitimately want input or a secret.
const checks = ref<Record<string, { status: number; ms: number } | { error: true }>>({})
async function checkRoutes(): Promise<void> {
  for (const route of publicRoutes.value) {
    if (route.method !== 'GET' || checks.value[route.url]) continue
    const began = Date.now()
    try {
      const res = await fetch(route.url)
      checks.value = { ...checks.value, [route.url]: { status: res.status, ms: Date.now() - began } }
    } catch {
      checks.value = { ...checks.value, [route.url]: { error: true } }
    }
  }
}
watch(() => [backendState.value, publicRoutes.value.length] as const, ([state]) => { if (state === 'live') void checkRoutes() }, { immediate: true })
function checkLabel(url: string): string {
  const c = checks.value[url]
  if (!c) return ''
  return 'error' in c ? t('widget.chat.outcome.unreachable') : `${c.status} · ${c.ms} ms`
}

// What the live backend throws when it runs. The build only loads a backend, so this is the
// first place a route that fails on every call shows up (see ~/widgets/apps/runIssues).
const runIssues = computed(() => (backendState.value === 'live' ? backendRunIssues(app.runs.value, own.value?.deployed_at) : []))
function fixRuns(): void {
  emit('send', t('widget.chat.outcome.fixRunsPrompt', { errors: runIssues.value.map(backendRunIssueLine).join('\n') }))
}

function fixDeploy(): void {
  emit('send', t('widget.chat.outcome.fixPrompt', { error: backendError.value ?? '' }))
}

const copied = ref<string | null>(null)
async function copy(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}${url}`)
    copied.value = url
    setTimeout(() => { if (copied.value === url) copied.value = null }, 1500)
  } catch {
    // No clipboard here: the URL stays on screen to select by hand.
  }
}
</script>

<template>
  <div v-if="backendState !== 'none'" class="wc-outcome-block" :data-state="backendState">
      <p class="wc-outcome-head">
        <UIcon :name="backendState === 'live' ? 'i-lucide-server' : backendState === 'failed' ? 'i-lucide-server-off' : backendState === 'off' ? 'i-lucide-cloud-off' : 'i-lucide-loader-circle'" class="size-3.5 shrink-0" :class="{ 'wc-outcome-spin': backendState === 'deploying' }" />
        <span>{{ t(`widget.chat.outcome.backend.${backendState}`) }}</span>
      </p>
      <template v-if="backendState === 'failed'">
        <p class="wc-result wc-result--error">{{ backendError }}</p>
        <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-wand-sparkles" class="mt-1" @click="fixDeploy">{{ t('widget.chat.outcome.fix') }}</UButton>
      </template>
      <ul v-if="publicRoutes.length && backendState === 'live'" class="wc-outcome-links">
        <li v-for="route in publicRoutes" :key="route.url" class="wc-outcome-link">
          <span class="wc-dim">{{ route.method }}</span>
          <a :href="route.url" target="_blank" rel="noopener" class="truncate">{{ route.url }}</a>
          <span v-if="checkLabel(route.url)" class="wc-dim shrink-0 tabular-nums">{{ checkLabel(route.url) }}</span>
          <button type="button" class="wc-outcome-copy" :aria-label="t('widget.chat.outcome.copy')" @click="copy(route.url)">
            <UIcon :name="copied === route.url ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3" />
          </button>
        </li>
      </ul>
      <div v-if="runIssues.length" class="wc-outcome-hold" data-testid="backend-run-issues">
        <p v-for="issue in runIssues" :key="issue.kind + ':' + issue.name" class="wc-result wc-result--error">
          {{ t(`widget.chat.outcome.runFails.${issue.kind}`, { name: issue.name, failed: issue.failed, total: issue.total }) }} {{ issue.error }}
        </p>
        <UButton size="xs" variant="soft" color="neutral" icon="i-lucide-wand-sparkles" class="mt-1" @click="fixRuns">{{ t('widget.chat.outcome.fix') }}</UButton>
      </div>
      <p v-if="needsUsername" class="wc-result wc-result--muted">{{ t('widget.chat.outcome.needsUsername') }}</p>
      <p v-if="missingSecrets.length" class="wc-result wc-result--muted">{{ t('widget.chat.outcome.missingSecrets', { names: missingSecrets.join(', ') }) }}</p>
      <div v-if="heldJobs.length || heldRoutes.length || (backendState === 'live' && app.needsTradeConsent.value)" class="wc-outcome-hold">
        <p v-if="heldJobs.length" class="wc-result">{{ t('widget.chat.outcome.heldJobs', { names: heldJobs.join(', ') }) }}</p>
        <p v-if="heldRoutes.length" class="wc-result">{{ t('widget.chat.outcome.heldRoutes', { names: heldRoutes.join(', ') }) }}</p>
        <p v-if="app.needsTradeConsent.value" class="wc-result">{{ t('widget.autoTrade.held') }}</p>
        <UButton size="xs" color="primary" variant="soft" icon="i-lucide-check" :loading="app.busy.value === 'approve'" @click="app.approve()">{{ t('widget.chat.outcome.approve') }}</UButton>
      </div>
    </div>
</template>
