<script setup lang="ts">
// The manifest's routes, Swagger-shaped like ApiTab's console: verb · URL · who may call
// it · Try it. The request fires at the REAL route through /api/widgets/apps/call with
// the viewer's session, so what the console proves is the deployed handler.
import type { ApiRouteSpec } from '~/widgets/apps/manifest'
import type { CallRouteResponse } from '~/widgets/apps/api'

const props = defineProps<{
  routes: Record<string, ApiRouteSpec>
  slug: string
  /** The deployer whose URL namespace the routes live under. */
  username: string | null
  /** A live deployment exists to call. */
  canCall: boolean
  call: (name: string, input: unknown) => Promise<CallRouteResponse>
}>()

const { t } = useI18n({ useScope: 'global' })

const openName = ref<string | null>(null)
const inputs = ref<Record<string, string>>({})
const results = ref<Record<string, CallRouteResponse | { error: string }>>({})
const running = ref<string | null>(null)

const items = computed(() => Object.entries(props.routes).map(([name, spec]) => ({ name, spec })))

function urlFor(name: string): string {
  return `/${props.username ?? '…'}/apps/${props.slug}/${name}`
}

function toggle(name: string) {
  openName.value = openName.value === name ? null : name
}

function inputError(name: string): string | null {
  const text = (inputs.value[name] ?? '').trim()
  if (!text) return null
  try {
    JSON.parse(text)
    return null
  } catch {
    return t('widget.app.routes.invalidInput')
  }
}

async function run(name: string) {
  if (inputError(name)) return
  const text = (inputs.value[name] ?? '').trim()
  const input = text ? JSON.parse(text) : {}
  running.value = name
  try {
    results.value[name] = await props.call(name, input)
  } catch (e) {
    results.value[name] = { error: (e as Error)?.message ?? 'Request failed' }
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

function tierColor(auth: string): 'success' | 'warning' | 'neutral' {
  if (auth === 'public') return 'success'
  if (auth === 'user') return 'warning'
  return 'neutral'
}

function tierLabel(auth: string): string {
  switch (auth) {
    case 'public': return t('widget.app.routes.auth.public')
    case 'user': return t('widget.app.routes.auth.user')
    case 'member': return t('widget.app.routes.auth.member')
    case 'owner': return t('widget.app.routes.auth.owner')
    default: return auth
  }
}
</script>

<template>
  <section class="flex flex-col gap-1.5">
    <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('widget.app.routes.title') }}</h3>
    <p v-if="!items.length" class="text-[11px] text-muted">{{ t('widget.app.routes.empty') }}</p>
    <div
      v-for="item in items"
      :key="item.name"
      class="app-route overflow-hidden rounded-md border border-default"
      :data-route="item.name"
    >
      <button
        type="button"
        class="flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left hover:bg-elevated"
        :aria-expanded="openName === item.name"
        @click="toggle(item.name)"
      >
        <UBadge size="sm" variant="subtle" :color="item.spec.method === 'GET' ? 'info' : 'warning'" :label="item.spec.method" />
        <span class="min-w-0 truncate font-mono text-xs">{{ urlFor(item.name) }}</span>
        <UBadge class="ml-auto" size="sm" variant="subtle" :color="tierColor(item.spec.auth)" :label="tierLabel(item.spec.auth)" />
      </button>

      <div v-if="openName === item.name" class="space-y-2 border-t border-default px-2 py-2">
        <label class="block text-[11px] text-muted" :for="`route-input-${item.name}`">{{ t('widget.app.routes.input') }}</label>
        <UTextarea
          :id="`route-input-${item.name}`"
          v-model="inputs[item.name]"
          :rows="3"
          size="xs"
          class="w-full font-mono"
          placeholder="{}"
        />
        <p v-if="inputError(item.name)" class="text-[11px] text-error">{{ inputError(item.name) }}</p>
        <div class="flex items-center gap-2">
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            :loading="running === item.name"
            :disabled="!canCall || !!inputError(item.name)"
            :label="t('widget.app.routes.tryIt')"
            @click="run(item.name)"
          />
          <span v-if="!canCall" class="text-[11px] text-dimmed">{{ t('widget.app.routes.deployToCall') }}</span>
        </div>

        <div v-if="results[item.name]" class="space-y-1">
          <p class="text-[10px] uppercase tracking-wide text-dimmed">{{ t('widget.app.routes.result') }}</p>
          <div v-if="'error' in results[item.name]!" class="text-xs text-error">
            {{ (results[item.name] as { error: string }).error }}
          </div>
          <template v-else>
            <div class="flex items-center gap-2 text-xs">
              <UBadge
                size="sm"
                variant="subtle"
                :color="(results[item.name] as CallRouteResponse).status < 400 ? 'success' : 'error'"
                :label="String((results[item.name] as CallRouteResponse).status)"
              />
              <span class="opacity-60">{{ (results[item.name] as CallRouteResponse).ms }}ms</span>
            </div>
            <pre class="max-h-64 overflow-auto rounded bg-elevated p-2 font-mono text-[11px] leading-snug">{{ pretty((results[item.name] as CallRouteResponse).body) }}</pre>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
