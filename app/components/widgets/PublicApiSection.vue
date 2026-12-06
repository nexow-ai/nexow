<script setup lang="ts">
// The Public API section of the Backend tab: a widget's declarative HTTP surface,
// as a console the author can read and exercise.
//
// Swagger-shaped on purpose: a list of controllers, each expanding into
// endpoints, each showing its verb, its URL, who may call it, what it takes and
// what it answers — plus a "Try it" that fires the REAL request at the REAL URL,
// so what the console proves is the deployed endpoint rather than a simulation.
//
// READ-MOSTLY. Endpoints are authored in Chat ("add an endpoint that returns the
// last 100 candles"), because a step pipeline is a poor thing to hand-write in a
// form and a good thing to describe in a sentence. What this section owns is the
// consequential half: seeing what is exposed, seeing who can reach it, picking
// which endpoints are public, publishing them (and, with them, the widget to the
// marketplace and/or community), and taking the API down.
//
// Two states it must never confuse, because the difference is who can see the
// data: the DRAFT spec on the widget record, and what is actually LIVE. The
// header says which is which, and every URL shown is a URL that really resolves.
//
// It used to be a tab of its own. It lives in Backend now because it is the same
// question — what does this widget serve — answered without a deployment: an app
// widget's routes sit above it, and for an app this section only appears while
// its record still carries a spec from before it had a backend (`legacy`).
import { computed, onMounted, ref, toRaw } from 'vue'
import { API_AUTH_TIERS, type FlatApiEndpoint, type WidgetApiAuth } from '~/widgets/apiSpec'
import type { PublishConnection } from '~/widgets/apiPublish'

const props = defineProps<{
  widgetId: string
  widgetTitle: string
  /** An APP widget's leftover spec: still served, but new endpoints belong in app.json. */
  legacy?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const api = useWidgetApi(() => props.widgetId)
const connections = useConnections()
const editorTabs = useWidgetEditorTab()
const shareHost = useShareHost()

onMounted(() => api.load())

/** The author's connections, in the shape the publish planner needs.
 *  `defaultConnectionForVenue` decides ties, so an author with two OANDA keys
 *  is not asked which one every time — see resolveStepConnection. */
const publishConnections = computed<PublishConnection[]>(() =>
  Object.values(connections.connections.value).map((c) => ({
    id: c.id,
    venueId: c.venueId,
    label: c.label,
    isDefault: connections.defaultConnectionForVenue(c.venueId)?.id === c.id
  }))
)

/** Endpoints grouped back into controllers for display. The flat list is the
 *  canonical order (URL order); this only regroups it. */
const controllers = computed(() => {
  const groups = new Map<string, FlatApiEndpoint[]>()
  for (const flat of api.endpoints.value) {
    const list = groups.get(flat.controller) ?? []
    list.push(flat)
    groups.set(flat.controller, list)
  }
  return [...groups.entries()].map(([name, list]) => ({ name, endpoints: list }))
})

const hasApi = computed(() => api.endpoints.value.length > 0)
/** First publish: the HTTP surface is not serving yet. The live console is a
 *  different state — this is the onboarding that explains the door, lets the
 *  author pick who may walk through it, and ships it. */
const isOffline = computed(() => !api.live.value.enabled)

// ---- Try it ----------------------------------------------------------------

const openPath = ref<string | null>(null)
const inputs = ref<Record<string, Record<string, string>>>({})
const results = ref<Record<string, { status: number, body: unknown, ms: number } | { error: string }>>({})
const running = ref<string | null>(null)

function toggle(path: string): void {
  openPath.value = openPath.value === path ? null : path
}

function inputFor(path: string): Record<string, string> {
  if (!inputs.value[path]) inputs.value[path] = {}
  return inputs.value[path]!
}

async function run(flat: FlatApiEndpoint): Promise<void> {
  const path = flat.path
  running.value = path
  try {
    results.value[path] = await api.tryIt(
      flat.controller, flat.endpoint.name, flat.endpoint.method, inputFor(path)
    )
  } catch (e) {
    results.value[path] = { error: (e as Error)?.message ?? 'Request failed' }
  } finally {
    running.value = null
  }
}

function pretty(value: unknown): string {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** A curl line the author can paste. Only ever shown for a LIVE endpoint, since
 *  an unpublished one has no URL that resolves. */
function curlFor(flat: FlatApiEndpoint): string | null {
  const url = api.urlFor(flat.controller, flat.endpoint.name, true)
  if (!url) return null
  const auth = flat.auth === 'public' ? '' : ` \\\n  -H 'authorization: Bearer nxw_…'`
  if (flat.endpoint.method === 'GET') return `curl '${url}'${auth}`
  return `curl -X POST '${url}'${auth} \\\n  -H 'content-type: application/json' \\\n  -d '{}'`
}

// ---- Publish ---------------------------------------------------------------

const confirming = ref(false)
const publishIssues = ref<string[]>([])
const toMarketplace = ref(true)
const toCommunity = ref(true)

const consequences = computed(() => api.preview(publishConnections.value).consequences)
const canPublish = computed(() => hasApi.value && api.valid.value)
/** With a destination on, the first publish also lists the widget; with none, it is
 *  the API alone. (A widget with no API is shared from its header, not from here.) */
const shipsWidget = computed(() => toMarketplace.value || toCommunity.value)

function goToChat(): void {
  editorTabs.set(props.widgetId, 'prompt')
}

function isPublic(flat: FlatApiEndpoint): boolean {
  return flat.auth === 'public'
}

/** Draft-only: flipping the switch writes the spec, publishing is still explicit. */
async function setEndpointPublic(flat: FlatApiEndpoint, value: boolean): Promise<void> {
  const next = structuredClone(toRaw(api.spec.value))
  const controller = next.controllers.find((c) => c.name === flat.controller)
  const endpoint = controller?.endpoints.find((e) => e.name === flat.endpoint.name)
  if (!endpoint) return
  if (value) {
    endpoint.auth = 'public' satisfies WidgetApiAuth
    delete endpoint.audience
    delete endpoint.audienceTag
  } else if (endpoint.auth === 'public') {
    endpoint.auth = 'owner'
  }
  await api.saveDraft(next)
}

async function publishApi(): Promise<boolean> {
  const out = await api.publish(publishConnections.value)
  if (out.ok) {
    confirming.value = false
    publishIssues.value = []
    return true
  }
  publishIssues.value = out.issues.map((i) => (i.at ? `${i.at}: ${i.message}` : i.message))
  return false
}

/** Live console: republish what is already serving. */
async function doPublish(): Promise<void> {
  await publishApi()
}

/** First publish: ship the selected public endpoints, then list the widget. */
async function doFirstPublish(): Promise<void> {
  if (!canPublish.value) return
  const ok = await publishApi()
  if (!ok) return
  if (toMarketplace.value) {
    await shareHost.shareCanvasWidget({ id: props.widgetId, title: props.widgetTitle })
    return
  }
  if (toCommunity.value) {
    await shareHost.shareCanvasCommunity({ id: props.widgetId, title: props.widgetTitle })
  }
}

function tierLabel(tier: string): string {
  return API_AUTH_TIERS.includes(tier as never)
    ? t(`widget.api.tier.${tier}`)
    : tier
}

function tierColor(tier: string): 'success' | 'warning' | 'neutral' {
  if (tier === 'public') return 'success'
  if (tier === 'user') return 'warning'
  return 'neutral'
}
</script>

<template>
  <WidgetsAppSection
    class="public-api-section"
    icon="i-lucide-webhook"
    :title="t('widget.api.title')"
    :count="hasApi ? api.endpoints.value.length : null"
  >
    <template #actions>
      <UBadge
        size="sm"
        :color="api.live.value.enabled ? 'success' : 'neutral'"
        variant="subtle"
        :label="api.live.value.enabled ? t('widget.api.live') : t('widget.api.notPublished')"
      />
    </template>

    <p v-if="legacy" class="public-api-legacy text-[11px] leading-snug text-muted">
      {{ t('widget.api.legacyNote') }}
    </p>

    <!-- Live: where it serves, and the one consequential action. -->
    <div v-if="!isOffline" class="flex flex-wrap items-center gap-2">
      <span v-if="api.live.value.slug" class="min-w-0 truncate font-mono text-xs opacity-70">
        /{{ api.live.value.ownerUsername }}/api/widgets/{{ api.live.value.slug }}
      </span>
      <UBadge
        v-if="api.unpublished.value && hasApi"
        size="sm"
        color="warning"
        variant="subtle"
        :label="t('widget.api.unpublishedChanges')"
      />
      <div class="ml-auto flex items-center gap-1.5">
        <UButton
          size="xs"
          variant="ghost"
          color="neutral"
          :label="t('widget.api.takeOffline')"
          @click="api.disable()"
        />
        <UButton
          v-if="hasApi"
          size="xs"
          color="primary"
          :loading="api.publishing.value"
          :disabled="!api.valid.value"
          :label="t('widget.api.republish')"
          @click="confirming = true"
        />
      </div>
    </div>

    <!-- Nothing declared: explain the door, and where endpoints come from. -->
    <div
      v-if="isOffline && !hasApi && !api.issues.value.length"
      class="public-api-empty flex flex-col items-center gap-2 py-1 text-center"
    >
      <div class="w-full max-w-[11rem]">
        <WidgetsApiEmptyArt class="api-empty-art" />
      </div>
      <div class="flex max-w-[20rem] flex-col items-center gap-1">
        <p class="text-[13px] font-semibold tracking-tight text-highlighted">
          {{ t('widget.api.emptyTitle') }}
        </p>
        <p class="text-[11px] leading-snug text-muted">
          {{ t('widget.api.emptyBody') }}
        </p>
        <p class="text-[11px] leading-snug text-muted">{{ t('widget.api.emptyHint') }}</p>
      </div>
      <UButton
        size="xs"
        color="neutral"
        variant="soft"
        icon="i-lucide-message-square"
        :label="t('widget.api.askInChat')"
        @click="goToChat"
      />
    </div>

    <!-- Spec problems. Shown inline while editing rather than only at publish. -->
    <UAlert
      v-if="api.issues.value.length"
      color="error"
      variant="subtle"
      :title="t('widget.api.invalidTitle')"
    >
      <template #description>
        <ul class="list-disc space-y-0.5 pl-4 text-xs">
          <li v-for="(issue, i) in api.issues.value" :key="i">
            <span v-if="issue.at" class="font-mono opacity-70">{{ issue.at }}</span>
            {{ issue.message }}
          </li>
        </ul>
      </template>
    </UAlert>

    <!-- The console. When unpublished, the switch on each row is which endpoints
         anyone may call — the rest stay private to the author. -->
    <div v-if="hasApi && isOffline" class="space-y-1">
      <div class="flex items-center justify-between gap-2">
        <h4 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('widget.api.publicEndpoints') }}
        </h4>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-message-square"
          :label="t('widget.api.askInChat')"
          @click="goToChat"
        />
      </div>
      <p class="text-[11px] leading-snug text-muted">{{ t('widget.api.publicEndpointsHint') }}</p>
    </div>
    <div v-for="controller in controllers" :key="controller.name" class="space-y-1">
      <h4 class="font-mono text-xs uppercase tracking-wide opacity-60">{{ controller.name }}</h4>

      <div
        v-for="flat in controller.endpoints"
        :key="flat.path"
        class="overflow-hidden rounded-md border border-default"
      >
        <div class="flex items-stretch">
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left hover:bg-elevated"
            :aria-expanded="openPath === flat.path"
            @click="toggle(flat.path)"
          >
            <UBadge
              size="sm"
              variant="subtle"
              :color="flat.endpoint.method === 'GET' ? 'info' : 'warning'"
              :label="flat.endpoint.method"
            />
            <span class="font-mono text-xs">{{ flat.endpoint.name }}</span>
            <span class="truncate text-xs opacity-60">{{ flat.endpoint.summary }}</span>
            <UBadge
              class="ml-auto"
              size="sm"
              variant="subtle"
              :color="tierColor(flat.auth)"
              :label="tierLabel(flat.auth)"
            />
          </button>
          <div
            v-if="isOffline"
            class="flex shrink-0 items-center pr-2"
            :data-public-toggle="flat.path"
            @click.stop
          >
            <USwitch
              :model-value="isPublic(flat)"
              size="xs"
              :aria-label="t('widget.api.makePublic', { name: flat.endpoint.name })"
              @update:model-value="(value: boolean) => setEndpointPublic(flat, value)"
            />
          </div>
        </div>

        <div v-if="openPath === flat.path" class="space-y-2 border-t border-default px-2 py-2">
          <p v-if="flat.endpoint.description" class="text-xs opacity-80">
            {{ flat.endpoint.description }}
          </p>

          <!-- What it reads, stated plainly: this is the author's key being spent. -->
          <p
            v-if="flat.endpoint.steps.some((s) => s.op === 'venue')"
            class="text-xs opacity-70"
          >
            {{ t('widget.api.usesYourKey') }}
          </p>

          <!-- Parameters. -->
          <div v-if="flat.endpoint.params?.length" class="space-y-1">
            <div
              v-for="param in flat.endpoint.params"
              :key="param.name"
              class="flex items-center gap-2"
            >
              <label :for="`${flat.path}-${param.name}`" class="w-28 shrink-0 font-mono text-xs">
                {{ param.name }}<span v-if="param.required" class="text-error">*</span>
              </label>
              <USelect
                v-if="param.enum?.length"
                :id="`${flat.path}-${param.name}`"
                v-model="inputFor(flat.path)[param.name]"
                size="xs"
                class="flex-1"
                :items="param.enum.map(String)"
              />
              <UInput
                v-else
                :id="`${flat.path}-${param.name}`"
                v-model="inputFor(flat.path)[param.name]"
                size="xs"
                class="flex-1"
                :placeholder="param.type"
              />
            </div>
          </div>

          <div class="flex items-center gap-2">
            <UButton
              size="xs"
              color="primary"
              variant="soft"
              :loading="running === flat.path"
              :disabled="!api.live.value.enabled"
              :label="t('widget.api.tryIt')"
              @click="run(flat)"
            />
            <span v-if="!api.live.value.enabled" class="text-xs opacity-60">
              {{ t('widget.api.publishToCall') }}
            </span>
          </div>

          <pre
            v-if="curlFor(flat)"
            class="overflow-x-auto rounded bg-elevated p-2 font-mono text-[11px] leading-snug"
          >{{ curlFor(flat) }}</pre>

          <div v-if="results[flat.path]" class="space-y-1">
            <div v-if="'error' in results[flat.path]!" class="text-xs text-error">
              {{ (results[flat.path] as { error: string }).error }}
            </div>
            <template v-else>
              <div class="flex items-center gap-2 text-xs">
                <UBadge
                  size="sm"
                  variant="subtle"
                  :color="(results[flat.path] as { status: number }).status < 400 ? 'success' : 'error'"
                  :label="String((results[flat.path] as { status: number }).status)"
                />
                <span class="opacity-60">{{ (results[flat.path] as { ms: number }).ms }}ms</span>
              </div>
              <pre
                class="max-h-64 overflow-auto rounded bg-elevated p-2 font-mono text-[11px] leading-snug"
              >{{ pretty((results[flat.path] as { body: unknown }).body) }}</pre>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- First publish: the API, and where the widget is listed with it. Republish keeps
         the confirm dialog instead, because by then the widget is already out. -->
    <div v-if="isOffline && hasApi" class="flex flex-col gap-2 pt-1">
      <h4 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
        {{ t('widget.api.whereTitle') }}
      </h4>

      <div
        class="flex items-start gap-2 rounded-lg border p-2.5"
        :class="toMarketplace ? 'border-primary/30 bg-primary/5' : 'border-default'"
      >
        <UIcon
          name="i-lucide-store"
          class="mt-0.5 size-4 shrink-0"
          :class="toMarketplace ? 'text-primary' : 'text-muted'"
        />
        <div class="min-w-0 flex-1">
          <p class="text-[12px] font-medium text-highlighted">{{ t('widget.api.toMarketplace') }}</p>
          <p class="text-[11px] leading-4 text-muted">{{ t('widget.api.toMarketplaceHint') }}</p>
        </div>
        <USwitch
          v-model="toMarketplace"
          size="sm"
          class="mt-0.5 shrink-0"
          :aria-label="t('widget.api.toMarketplace')"
        />
      </div>

      <div
        class="flex items-start gap-2 rounded-lg border p-2.5"
        :class="toCommunity ? 'border-primary/30 bg-primary/5' : 'border-default'"
      >
        <UIcon
          name="i-lucide-megaphone"
          class="mt-0.5 size-4 shrink-0"
          :class="toCommunity ? 'text-primary' : 'text-muted'"
        />
        <div class="min-w-0 flex-1">
          <p class="text-[12px] font-medium text-highlighted">{{ t('widget.api.toCommunity') }}</p>
          <p class="text-[11px] leading-4 text-muted">{{ t('widget.api.toCommunityHint') }}</p>
        </div>
        <USwitch
          v-model="toCommunity"
          size="sm"
          class="mt-0.5 shrink-0"
          :aria-label="t('widget.api.toCommunity')"
        />
      </div>

      <ul v-if="consequences.length" class="list-disc space-y-1 pl-4 text-[11px] text-muted">
        <li v-for="(line, i) in consequences" :key="i">{{ line }}</li>
      </ul>
      <ul v-if="publishIssues.length" class="list-disc space-y-1 pl-4 text-xs text-error">
        <li v-for="(line, i) in publishIssues" :key="i">{{ line }}</li>
      </ul>

      <UButton
        color="primary"
        :loading="api.publishing.value"
        :disabled="!canPublish"
        :label="shipsWidget ? t('widget.api.publishWidget') : t('widget.api.publish')"
        class="self-stretch sm:self-end"
        @click="doFirstPublish"
      />
    </div>

    <!-- Publish confirmation. States consequences, not settings. -->
    <UiModal v-model:open="confirming" :title="t('widget.api.confirmTitle')">
      <template #body>
        <div class="space-y-3 text-sm">
          <ul v-if="consequences.length" class="list-disc space-y-1 pl-4">
            <li v-for="(line, i) in consequences" :key="i">{{ line }}</li>
          </ul>
          <p v-else class="opacity-70">{{ t('widget.api.confirmNothing') }}</p>
          <ul v-if="publishIssues.length" class="list-disc space-y-1 pl-4 text-xs text-error">
            <li v-for="(line, i) in publishIssues" :key="i">{{ line }}</li>
          </ul>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            :label="t('widget.api.cancel')"
            @click="confirming = false"
          />
          <UButton
            size="sm"
            color="primary"
            :loading="api.publishing.value"
            :label="t('widget.api.confirmPublish')"
            @click="doPublish"
          />
        </div>
      </template>
    </UiModal>
  </WidgetsAppSection>
</template>
