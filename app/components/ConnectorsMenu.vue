<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { PROVIDER_LIST, type MarketProvider } from '~/utils/providers'
import { useConnectors } from '~/composables/useConnectors'

const { connections, ensureLoaded, isConnected, connect, disconnect } = useConnectors()

onMounted(ensureLoaded)

const open = ref(false)

interface FormState {
  apiKey: string
  meta: Record<string, string>
}

const forms = reactive<Record<string, FormState>>({})
const errors = reactive<Record<string, string>>({})
const busy = ref<string | null>(null)

function defaultMeta(p: MarketProvider): Record<string, string> {
  const meta: Record<string, string> = {}
  for (const f of p.fields) {
    if (f.type === 'select' && f.options?.length) meta[f.key] = f.options[0]!.value
    else meta[f.key] = ''
  }
  return meta
}

function formFor(p: MarketProvider): FormState {
  if (!forms[p.id]) forms[p.id] = { apiKey: '', meta: defaultMeta(p) }
  return forms[p.id]!
}

async function onConnect(p: MarketProvider) {
  const form = formFor(p)
  if (p.requiresKey && !form.apiKey.trim()) {
    errors[p.id] = 'API key required'
    return
  }
  busy.value = p.id
  errors[p.id] = ''
  try {
    await connect(p.id, { apiKey: form.apiKey.trim(), meta: { ...form.meta } })
    form.apiKey = ''
  } catch (e) {
    errors[p.id] = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = null
  }
}

async function onDisconnect(p: MarketProvider) {
  busy.value = p.id
  try {
    await disconnect(p.id)
  } finally {
    busy.value = null
  }
}

// Number of providers actively connected (with a stored key).
const connectedCount = computed(() => Object.keys(connections.value).length)
</script>

<template>
  <div class="relative">
    <UButton
      icon="i-lucide-plug"
      color="neutral"
      variant="ghost"
      size="sm"
      :label="connectedCount ? `Connectors · ${connectedCount}` : 'Connectors'"
      @click="open = !open"
    />

    <!-- Backdrop closes the panel -->
    <div v-if="open" class="fixed inset-0 z-40" @click="open = false" />

    <!-- Panel -->
    <div
      v-if="open"
      class="absolute right-0 top-full z-50 mt-1 w-80 rounded-xl border border-default bg-default p-2 shadow-lg"
    >
      <div class="px-1 pb-2 pt-1 text-xs font-medium text-muted">Data providers</div>

      <div class="flex flex-col gap-1.5">
        <div
          v-for="p in PROVIDER_LIST"
          :key="p.id"
          class="rounded-lg border border-default p-2"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="text-sm font-medium text-highlighted">{{ p.name }}</span>
                <span
                  v-if="isConnected(p.id)"
                  class="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                >Connected</span>
                <span
                  v-else-if="!p.requiresKey"
                  class="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted"
                >Public</span>
              </div>
              <p class="mt-0.5 truncate text-[11px] text-dimmed">{{ p.description }}</p>
            </div>
            <UButton
              v-if="isConnected(p.id)"
              size="xs"
              color="neutral"
              variant="soft"
              label="Disconnect"
              :loading="busy === p.id"
              @click="onDisconnect(p)"
            />
          </div>

          <!-- Connected meta -->
          <div
            v-if="isConnected(p.id) && connections[p.id]?.meta"
            class="mt-1.5 flex flex-wrap gap-1"
          >
            <span
              v-for="(val, key) in connections[p.id]!.meta"
              :key="key"
              class="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted"
            >{{ key }}: {{ val }}</span>
          </div>

          <!-- Connect form -->
          <div v-else-if="p.requiresKey" class="mt-2 flex flex-col gap-1.5">
            <input
              v-model="formFor(p).apiKey"
              type="password"
              placeholder="Paste API key / token"
              autocomplete="off"
              class="w-full rounded-md border border-default bg-default/40 px-2 py-1 text-xs outline-none focus:border-primary/60"
            >
            <template v-for="f in p.fields" :key="f.key">
              <select
                v-if="f.type === 'select'"
                v-model="formFor(p).meta[f.key]"
                class="w-full rounded-md border border-default bg-default/40 px-2 py-1 text-xs outline-none focus:border-primary/60"
              >
                <option v-for="o in f.options" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
              <input
                v-else
                v-model="formFor(p).meta[f.key]"
                type="text"
                :placeholder="f.placeholder || f.label"
                class="w-full rounded-md border border-default bg-default/40 px-2 py-1 text-xs outline-none focus:border-primary/60"
              >
            </template>
            <UButton
              size="xs"
              color="primary"
              class="self-start"
              label="Connect"
              :loading="busy === p.id"
              @click="onConnect(p)"
            />
            <p v-if="errors[p.id]" class="text-[11px] text-error">{{ errors[p.id] }}</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
