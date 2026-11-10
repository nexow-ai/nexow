<script setup lang="ts">
// What the last build put online: its backend and its public API, live state and URLs, what
// still needs something from the owner, and what went wrong with a way to fix it. Under the
// newest built turn only, because this is the widget's state now, not a record of that turn.
import { computed, onMounted, ref, watch } from 'vue'
import { getWidgetRecord } from '~/widgets/db'
import type { WidgetRecord } from '~/widgets/db'
import { isAppVersion } from '~/widgets/apps/tree'
import { flattenEndpoints } from '~/widgets/apiSpec'
import { useWidgetApi } from '~/composables/widgets/useWidgetApi'
import { useConnections } from '~/composables/connections/useConnections'
import { useWidgetApiPublishAttempts } from '~/composables/widgets/useWidgetDeployAttempts'

const props = defineProps<{
  widgetId: string
  /** The version this card speaks for: it reloads when a newer build lands. */
  versionId?: string
  username?: string | null
}>()
const emit = defineEmits<{ send: [text: string] }>()

const { t } = useI18n({ useScope: 'global' })
const record = ref<WidgetRecord | null>(null)
const lineageId = computed(() => record.value?.lineage?.id ?? null)
const active = computed(() => record.value?.versions.find((v) => v.id === record.value?.activeVersionId) ?? null)
const isApp = computed(() => isAppVersion(active.value))
const hasSpec = computed(() => !!record.value?.api?.controllers?.length)

const api = useWidgetApi(() => props.widgetId)
const { connections, defaultConnectionForVenue } = useConnections()
const apiAttempts = useWidgetApiPublishAttempts()
const apiAttempt = computed(() => apiAttempts.value[props.widgetId] ?? null)

async function reload(): Promise<void> {
  record.value = (await getWidgetRecord(props.widgetId).catch(() => null)) ?? null
  if (hasSpec.value) await api.load()
}
onMounted(reload)
watch(() => props.versionId, reload)
// A publish landing after this card mounted has a live state to read.
watch(() => apiAttempt.value?.state, (state) => { if (state === 'published') void reload() })

const live = computed(() => api.live.value)
const liveEndpoints = computed(() => (live.value.enabled ? live.value.endpoints ?? [] : []))
const apiLinks = computed(() => liveEndpoints.value
  .map((e) => ({ path: `${e.controller}/${e.name}`, auth: e.auth, url: api.urlFor(e.controller, e.name) }))
  .filter((e): e is { path: string; auth: string; url: string } => !!e.url)
  .slice(0, 4))
/** Endpoints reading through the owner's connection that asked for more than they serve at. */
const heldEndpoints = computed(() => {
  const spec = record.value?.api
  if (!spec || !live.value.enabled) return []
  const serving = new Map(liveEndpoints.value.map((e) => [`${e.controller}/${e.name}`, e.auth]))
  return flattenEndpoints(spec)
    .filter((f) => f.auth !== 'owner' && serving.get(f.path) === 'owner' && f.endpoint.steps.some((s) => s.op === 'venue'))
    .map((f) => f.path)
})
const apiIssues = computed(() => (apiAttempt.value?.state === 'refused' ? apiAttempt.value.issues ?? [] : []))
const apiUnpublished = computed(() => hasSpec.value && !live.value.enabled && apiAttempt.value?.state !== 'publishing')

function connectionsForPublish() {
  return Object.values(connections.value).map((c) => ({ id: c.id, venueId: c.venueId, label: c.label, isDefault: defaultConnectionForVenue(c.venueId)?.id === c.id }))
}
const publishing = ref(false)
async function publishApi(): Promise<void> {
  publishing.value = true
  try {
    const out = await api.publish(connectionsForPublish())
    apiAttempts.value = { ...apiAttempts.value, [props.widgetId]: out.ok ? { state: 'published' } : { state: 'refused', issues: out.issues.map((i) => i.message) } }
  } finally {
    publishing.value = false
  }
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

const showApi = computed(() => hasSpec.value && (liveEndpoints.value.length > 0 || apiUnpublished.value || apiAttempt.value?.state === 'publishing'))
</script>

<template>
  <div v-if="(isApp && lineageId) || showApi" class="wc-row wc-outcome" data-testid="build-outcome">
    <WidgetsChatBuildOutcomeBackend
      v-if="isApp && lineageId"
      :widget-id="widgetId"
      :lineage-id="lineageId"
      :version-id="versionId"
      :username="username"
      @send="emit('send', $event)"
    />

    <div v-if="showApi" class="wc-outcome-block">
      <p class="wc-outcome-head">
        <UIcon name="i-lucide-globe" class="size-3.5 shrink-0" />
        <span>{{ liveEndpoints.length ? t('widget.chat.outcome.api.live') : apiAttempt?.state === 'publishing' ? t('widget.chat.outcome.api.publishing') : t('widget.chat.outcome.api.draft') }}</span>
      </p>
      <ul v-if="apiLinks.length" class="wc-outcome-links">
        <li v-for="link in apiLinks" :key="link.url" class="wc-outcome-link">
          <span class="wc-dim">{{ link.auth }}</span>
          <a :href="link.url" target="_blank" rel="noopener" class="truncate">{{ link.url }}</a>
          <button type="button" class="wc-outcome-copy" :aria-label="t('widget.chat.outcome.copy')" @click="copy(link.url)">
            <UIcon :name="copied === link.url ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3" />
          </button>
        </li>
      </ul>
      <p v-if="liveEndpoints.length && !apiLinks.length" class="wc-result wc-result--muted">{{ t('widget.chat.outcome.needsUsername') }}</p>
      <p v-for="issue in apiIssues" :key="issue" class="wc-result wc-result--error">{{ issue }}</p>
      <div v-if="heldEndpoints.length" class="wc-outcome-hold">
        <p class="wc-result">{{ t('widget.chat.outcome.heldEndpoints', { names: heldEndpoints.join(', ') }) }}</p>
        <UButton size="xs" color="primary" variant="soft" icon="i-lucide-check" :loading="publishing" @click="publishApi">{{ t('widget.chat.outcome.approve') }}</UButton>
      </div>
      <UButton v-else-if="apiUnpublished" size="xs" color="primary" variant="soft" icon="i-lucide-upload" class="mt-1" :loading="publishing" @click="publishApi">{{ t('widget.chat.outcome.publish') }}</UButton>
    </div>
  </div>
</template>
