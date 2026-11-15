<script setup lang="ts">
// The Backend tab — what an app widget's backend is doing, and the controls over it.
// (BackendTab mounts this for app widgets; a browser-only widget gets its Public API instead.)
//
// Reads the ACTIVE version's tree (what deploys), not the rail's reading head: the
// manifest shown here is the one a Deploy would ship. The deployment state comes from
// useWidgetApp (routes + live channel); everything the manifest declares — jobs, routes,
// secrets, collections — is listed from the tree so the author sees the contract even
// before the first deploy.
//
// The panel reads the version record from IndexedDB AFTER this mounts, so the first frames
// have no tree and no lineage: show a skeleton until both are known and the first status
// read has answered, rather than a "Not deployed" + Deploy that is not true yet.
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

/** Nothing trustworthy to show yet: the tree / lineage are still being read, or the first
 *  status read is in flight. A failed read is NOT booting — it shows its error + Retry. */
const booting = computed(() =>
  !props.files.length || !props.lineageId || (!app.loaded.value && !app.error.value)
)

const jobCount = computed(() => Object.keys(manifest.value?.jobs ?? {}).length)
const routeCount = computed(() => Object.keys(manifest.value?.api ?? {}).length)
const secretCount = computed(() => (manifest.value?.secrets ?? []).length)
const runCount = computed(() => app.runs.value.length)

/** Sections app.json leaves out collapse into one quiet line instead of three
 *  "No … declared" cards. */
const undeclared = computed(() => {
  if (!manifest.value) return ''
  const names: string[] = []
  if (!jobCount.value) names.push(t('widget.app.jobs.title'))
  if (!routeCount.value) names.push(t('widget.app.routes.title'))
  if (!secretCount.value) names.push(t('widget.app.secrets.title'))
  return names.join(' · ')
})
</script>

<template>
  <!-- `[&>*]:shrink-0`: the cards scroll as a column; without it an expanded run squeezes
       every card (overflow-hidden lets them shrink below their content) and clips them. -->
  <div class="app-backend-tab flex h-full flex-col gap-2.5 overflow-y-auto p-2.5 text-sm [&>*]:shrink-0">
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
      icon="i-lucide-file-warning"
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

    <!-- First frames: the record / status are still on their way. -->
    <div v-if="booting" class="app-backend-skeleton flex flex-col gap-2.5" :aria-label="t('widget.app.loading')" aria-busy="true">
      <div class="flex items-center gap-2.5 rounded-lg border border-default p-2.5">
        <USkeleton class="size-8 rounded-md" />
        <div class="flex flex-1 flex-col gap-1.5">
          <USkeleton class="h-3.5 w-24" />
          <USkeleton class="h-2.5 w-40" />
        </div>
      </div>
      <div v-for="n in 2" :key="n" class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
        <USkeleton class="h-3 w-20" />
        <USkeleton class="h-7 w-full" />
        <USkeleton class="h-7 w-full" />
      </div>
    </div>

    <template v-else>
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
        :loading="app.loading.value"
        :live="app.connected.value"
        @deploy="onDeploy"
        @undeploy="app.undeploy()"
        @pause="(paused: boolean) => app.pause(paused)"
        @set-target="(target) => app.setTarget(target)"
        @refresh="app.retry()"
      />

      <WidgetsAppSection v-if="jobCount" icon="i-lucide-clock" :title="t('widget.app.jobs.title')" :count="jobCount">
        <WidgetsAppJobsList
          :specs="manifest?.jobs ?? {}"
          :rows="app.jobs.value"
          :busy="app.busy.value"
          :disabled="!app.own.value || app.own.value.status === 'removed'"
          :results="jobResults"
          @run="onRun"
          @resume="app.pause(false)"
        />
      </WidgetsAppSection>

      <WidgetsAppSection icon="i-lucide-history" :title="t('widget.app.runs.title')" :count="runCount || null">
        <WidgetsAppRunsList :runs="app.runs.value" headless :limit="6" />
      </WidgetsAppSection>

      <WidgetsAppSection v-if="routeCount" icon="i-lucide-route" :title="t('widget.app.routes.title')" :count="routeCount">
        <WidgetsAppRoutesSection
          :routes="manifest?.api ?? {}"
          :slug="manifest?.slug ?? ''"
          :username="routeUsername"
          :can-call="canCall"
          :call="app.callRoute"
        />
      </WidgetsAppSection>

      <WidgetsAppSection v-if="secretCount" icon="i-lucide-key-round" :title="t('widget.app.secrets.title')" :count="secretCount">
        <WidgetsAppSecretsEditor
          :names="manifest?.secrets ?? []"
          :secrets="app.secrets.value"
          :busy="app.busy.value"
          :disabled="!lineageId"
          @save="(name: string, value: string) => app.putSecret(name, value)"
          @clear="(name: string) => app.putSecret(name, null)"
        />
      </WidgetsAppSection>

      <WidgetsAppSection v-if="manifest?.membership" icon="i-lucide-users" :title="t('widget.app.members.title')" :count="membersCount">
        <WidgetsAppMembersList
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
      </WidgetsAppSection>

      <p v-if="undeclared" class="app-undeclared px-1 text-[11px] text-dimmed">
        {{ t('widget.app.notDeclared', { list: undeclared }) }}
      </p>

      <!-- What the host adds below the deployment (BackendTab: a leftover Public API). -->
      <slot />
    </template>
  </div>
</template>
