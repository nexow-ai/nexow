<script setup lang="ts">
// The Backend tab — what an app widget's backend is doing, and the controls over it.
//
// Reads the ACTIVE version's tree (what deploys), not the rail's reading head: the
// manifest shown here is the one a Deploy would ship. The deployment state comes from
// useWidgetApp (routes + live channel); everything the manifest declares — jobs, routes,
// secrets, collections — is listed from the tree so the author sees the contract even
// before the first deploy.
import type { WidgetFile } from '~/widgets/files'
import type { WidgetLineage } from '~/widgets/lineage'
import { lineageOwner } from '~/widgets/lineage'
import { appManifestOf } from '~/widgets/apps/tree'
import type { RunJobResponse } from '~/widgets/apps/api'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'

const props = defineProps<{
  widgetId: string
  /** The ACTIVE version's whole tree. */
  files: WidgetFile[]
  lineageId?: string
  lineage?: WidgetLineage
  /** This copy was installed (marketplace / feed), so a canonical deployment may exist. */
  installed?: boolean
  activeVersionId?: string | null
  ordinals?: Record<string, number>
}>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const app = useWidgetApp(() => props.widgetId, () => props.lineageId)

const validation = computed(() => appManifestOf(props.files))
const manifest = computed(() => (validation.value?.ok ? validation.value.manifest : null))
const issues = computed(() => validation.value?.ok === false ? validation.value.issues : [])

const ownerId = computed(() => lineageOwner(props.lineage))
const isOwner = computed(() => !ownerId.value || ownerId.value === auth.userId.value)
const canSwitchTarget = computed(() => !!props.installed && !isOwner.value)

/** Whose URL namespace the routes live under: the deployer this copy resolves to. */
const routeUsername = computed(() => {
  if (app.target.value === 'canonical' && !isOwner.value) {
    return props.lineage?.forkedFrom?.authorUsername ?? props.lineage?.originAuthorUsername ?? null
  }
  return auth.profile.value?.username ?? null
})

const jobResults = ref<Record<string, RunJobResponse | null>>({})
const membersLoaded = ref(false)

async function onRun(name: string) {
  const out = await app.runJob(name)
  jobResults.value = { ...jobResults.value, [name]: out }
}

async function onLoadMembers() {
  await app.loadMembers()
  membersLoaded.value = true
}

function onDeploy() {
  void app.deploy(props.activeVersionId ?? undefined)
}

const membersCount = computed(() => app.own.value?.membersCount ?? app.members.value.length)
const canCall = computed(() => app.status.value === 'live')
</script>

<template>
  <div class="app-backend-tab flex h-full flex-col gap-3 overflow-y-auto p-3 text-sm">
    <UAlert
      v-if="app.engine.value === 'off'"
      color="warning"
      variant="subtle"
      icon="i-lucide-cloud-off"
      :title="t('widget.chat.outcome.backend.off')"
    />
    <UAlert
      v-if="issues.length"
      color="error"
      variant="subtle"
      :title="t('widget.app.manifestInvalid')"
    >
      <template #description>
        <ul class="list-disc space-y-0.5 pl-4 text-xs">
          <li v-for="(issue, i) in issues" :key="i">
            <span v-if="issue.at" class="font-mono opacity-70">{{ issue.at }}</span>
            {{ issue.message }}
          </li>
        </ul>
      </template>
    </UAlert>

    <WidgetsAppDeployStatus
      :status="app.status.value"
      :own="app.own.value"
      :canonical="app.canonical.value"
      :target="app.target.value"
      :active-version-id="activeVersionId ?? null"
      :ordinals="ordinals ?? {}"
      :can-switch-target="canSwitchTarget"
      :busy="app.busy.value"
      :error="app.error.value"
      :loaded="app.loaded.value"
      @deploy="onDeploy"
      @undeploy="app.undeploy()"
      @pause="(paused: boolean) => app.pause(paused)"
      @set-target="(target) => app.setTarget(target)"
    />

    <WidgetsAppJobsList
      :specs="manifest?.jobs ?? {}"
      :rows="app.jobs.value"
      :busy="app.busy.value"
      :disabled="!app.own.value || app.own.value.status === 'removed'"
      :results="jobResults"
      @run="onRun"
      @resume="app.pause(false)"
    />

    <WidgetsAppRunsList :runs="app.runs.value" />

    <WidgetsAppRoutesSection
      :routes="manifest?.api ?? {}"
      :slug="manifest?.slug ?? ''"
      :username="routeUsername"
      :can-call="canCall"
      :call="app.callRoute"
    />

    <WidgetsAppSecretsEditor
      :names="manifest?.secrets ?? []"
      :secrets="app.secrets.value"
      :busy="app.busy.value"
      :disabled="!lineageId"
      @save="(name: string, value: string) => app.putSecret(name, value)"
      @clear="(name: string) => app.putSecret(name, null)"
    />

    <WidgetsAppMembersList
      v-if="manifest?.membership"
      :members="app.members.value"
      :count="membersCount"
      :loading="app.membersLoading.value"
      :loaded="membersLoaded"
      :is-owner="isOwner && app.target.value !== 'canonical' || isOwner"
      :busy="app.busy.value"
      @load="onLoadMembers"
      @set-role="(userId: string, role: string) => app.setMemberRole(userId, role)"
      @set-status="(userId: string, status: string) => app.setMemberStatus(userId, status)"
    />
  </div>
</template>
