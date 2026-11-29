<script setup lang="ts">
// "Backend not deployed": the host's one-line answer to a widget whose ctx.db.query and
// ctx.backend.call resolve empty because nothing is running behind them. Those empties
// are the documented contract, so the widget itself cannot tell the viewer why.
//
// Only for someone who can deploy this copy: the signed-in owner of the lineage, on their
// own canvas. An installed copy of someone else's widget talks to its author's deployment,
// and a viewer there has nothing to click. A collab guest's copy and a privacy-mode account
// are out too, because the deploy route reads the tree from the viewer's cloud docs.
//
// The head's last known state keeps this from asking the server for every app widget at
// boot: a head that says the backend is live stays quiet until the bridge says otherwise.
import { heldJobName } from '~/widgets/apps/manifest'
import { getWidgetRecord } from '~/widgets/db'
import { lineageOwner, type WidgetLineage } from '~/widgets/lineage'
import { widgetCollabId } from '~/sync/collabRouting'
import { isCloudMode } from '~/sync/mode'
import { useAuth } from '~/composables/account/useAuth'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'

const props = defineProps<{
  widgetId: string
  /** The bridge just saw a call answered empty for want of a deployment. */
  missed: boolean
}>()

const emit = defineEmits<{ deployed: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()

const lineage = ref<WidgetLineage | undefined>()
const headRead = ref(false)
const headLive = ref(false)
const app = useWidgetApp(() => props.widgetId, () => lineage.value?.id, { live: false })

const canDeploy = computed(() => {
  if (!auth.isAuthenticated.value || !isCloudMode() || widgetCollabId(props.widgetId)) return false
  const owner = lineageOwner(lineage.value)
  return !owner || owner === auth.userId.value
})

// The deploy a build's commit started. While it runs there is nothing to offer: the backend is
// on its way, and a Deploy button here would race it.
const { attempts } = useWidgetDeployAttempts()
const autoDeploy = computed(() => attempts.value[props.widgetId] ?? null)
const deploying = computed(() => app.busy.value === 'deploy')
const unserved = computed(() => app.status.value === 'none' || app.status.value === 'error')
/** What an automatic deploy held for the owner's yes. Said here too, because a first build
 *  flips to the widget, and the chat's card with its Approve button is no longer on screen. */
const heldNames = computed(() => [
  ...app.jobs.value.filter((j) => j.pause_reason === 'approval').map((j) => heldJobName(j.name, app.own.value?.manifest)),
  ...Object.keys(app.own.value?.manifest?.heldRoutes ?? {})
])
/** A live app whose agents can trade, waiting for the trade & risk warning. */
const needsTradeConsent = computed(() => canDeploy.value && app.status.value === 'live' && app.needsTradeConsent.value)
const showHeld = computed(() => canDeploy.value && app.status.value === 'live' && (heldNames.value.length > 0 || needsTradeConsent.value))
const visible = computed(() => {
  if (!canDeploy.value || autoDeploy.value?.state === 'deploying') return false
  return showHeld.value || autoDeploy.value?.state === 'refused' || (app.loaded.value && (unserved.value || deploying.value))
})
const errorText = computed(() => app.error.value ?? (autoDeploy.value?.state === 'refused' ? autoDeploy.value.message : null) ?? (app.status.value === 'error' ? app.own.value?.status_error ?? null : null))

let asked = false
function askServer(): void {
  if (asked || !canDeploy.value) return
  asked = true
  void app.load()
}

onMounted(async () => {
  const record = await getWidgetRecord(props.widgetId).catch(() => undefined)
  lineage.value = record?.lineage
  if (record?.app?.target) app.target.value = record.app.target
  headLive.value = record?.app?.status?.state === 'live'
  headRead.value = true
})

// canDeploy is watched too: on a boot, the session can arrive after the head was read.
watch([headRead, () => props.missed, canDeploy], ([read, missed]) => {
  if (read && (missed || !headLive.value)) askServer()
})

// An automatic deploy finished: what the server said before it is out of date.
watch(() => autoDeploy.value?.state, (state, was) => {
  if (was === 'deploying' && state !== 'deploying') void app.load()
})

async function deploy(): Promise<void> {
  if (await app.deploy()) emit('deployed')
}
</script>

<template>
  <div
    v-if="visible"
    class="flex shrink-0 items-center gap-2 border-b border-default bg-elevated px-2 py-1 text-[11px]"
    role="status"
    data-app-not-deployed
    @pointerdown.stop
  >
    <UIcon :name="showHeld ? 'i-lucide-shield-question' : 'i-lucide-server-off'" class="size-3 shrink-0 text-warning" aria-hidden="true" />
    <span class="shrink-0 font-medium text-highlighted">{{ showHeld ? (heldNames.length ? t('widget.app.heldStrip', { names: heldNames.join(', ') }) : t('widget.autoTrade.strip')) : t('widget.app.notDeployedStrip') }}</span>
    <span v-if="errorText" class="min-w-0 flex-1 truncate font-mono text-error" :title="errorText">{{ errorText }}</span>
    <UButton
      v-if="showHeld"
      class="ml-auto shrink-0"
      size="xs"
      color="primary"
      icon="i-lucide-check"
      :label="t('widget.chat.outcome.approve')"
      :loading="app.busy.value === 'approve'"
      @click="app.approve()"
    />
    <UButton
      v-else
      class="ml-auto shrink-0"
      size="xs"
      color="primary"
      icon="i-lucide-rocket"
      :label="t('widget.app.deploy')"
      :loading="deploying"
      :disabled="!!app.busy.value"
      @click="deploy"
    />
  </div>
</template>
