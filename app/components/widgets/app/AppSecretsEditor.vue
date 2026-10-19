<script setup lang="ts">
// The manifest's secret NAMES with a write-only input each. A value goes up once and is
// never read back: the editor shows set / not set and when, and clears its field the
// moment the value leaves — there is no code path that puts a secret value in the DOM
// after the keystrokes that typed it.
import type { AppSecretRow } from '~/widgets/apps/api'
import { formatRelativeTime } from '~/utils/relativeTime'

const props = defineProps<{
  names: string[]
  secrets: AppSecretRow[]
  busy: string | null
  disabled?: boolean
}>()

const emit = defineEmits<{ save: [name: string, value: string]; clear: [name: string] }>()

const { t } = useI18n({ useScope: 'global' })
const now = useNowTick()

const drafts = ref<Record<string, string>>({})

const rows = computed(() =>
  props.names.map((name) => {
    const row = props.secrets.find((s) => s.name === name)
    return { name, set: !!row?.set, updatedAt: row?.updatedAt ?? null }
  })
)

function save(name: string) {
  const value = drafts.value[name] ?? ''
  if (!value) return
  // Clear before the request resolves: the editor's copy of the value is gone the instant
  // it is handed over, whatever the server says.
  drafts.value = { ...drafts.value, [name]: '' }
  emit('save', name, value)
}

function updated(at: string | null): string {
  return at ? formatRelativeTime(at, now.value, { now: t('widget.app.health.due') }) : ''
}
</script>

<template>
  <section class="flex flex-col gap-1.5">
    <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('widget.app.secrets.title') }}</h3>
    <p v-if="!rows.length" class="text-[11px] text-muted">{{ t('widget.app.secrets.empty') }}</p>
    <template v-else>
      <p class="text-[11px] text-muted">{{ t('widget.app.secrets.hint') }}</p>
      <div
        v-for="row in rows"
        :key="row.name"
        class="app-secret flex flex-wrap items-center gap-2 rounded-md border border-default px-2 py-1.5"
        :data-secret="row.name"
      >
        <span class="min-w-0 font-mono text-xs text-highlighted">{{ row.name }}</span>
        <UBadge
          size="sm"
          variant="subtle"
          :color="row.set ? 'success' : 'neutral'"
          :label="row.set ? t('widget.app.secrets.set') : t('widget.app.secrets.unset')"
        />
        <span v-if="row.set && row.updatedAt" class="text-[10px] text-dimmed">
          {{ t('widget.app.secrets.updated', { when: updated(row.updatedAt) }) }}
        </span>
        <div class="ml-auto flex min-w-0 items-center gap-1">
          <UInput
            v-model="drafts[row.name]"
            type="password"
            size="xs"
            autocomplete="off"
            class="w-40 max-w-full"
            :placeholder="t('widget.app.secrets.placeholder')"
            :aria-label="row.name"
            :disabled="disabled"
            @keydown.enter.prevent="save(row.name)"
          />
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            :label="t('widget.app.secrets.save')"
            :loading="busy === `secret:${row.name}`"
            :disabled="disabled || !drafts[row.name]"
            @click="save(row.name)"
          />
          <UButton
            v-if="row.set"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            :aria-label="t('widget.app.secrets.clear')"
            :disabled="disabled || !!busy"
            @click="emit('clear', row.name)"
          />
        </div>
      </div>
    </template>
  </section>
</template>
