<script setup lang="ts">
// The history of one Library card, in a dialog with room to read it.
//
// Two lists:
//   * VERSIONS — the card's own history. Each prompt adds one, and the card follows the
//     newest; "Guardar esta versión" freezes any of them as a card of its own, so keeping
//     two versions of a widget is one click, not an accident of how often it was built.
//   * OLDER COPIES — automatic copies filed before the Library kept one living card per
//     widget. The owner keeps the ones they want; the ones a newer card already holds can
//     go in one go.
import { commitIdOf } from '~/widgets/commitId'
import { libraryAgeStamp } from '~/widgets/libraryOrganisation'
import type { LibraryEntry, WidgetVersion } from '~/widgets/db'

const props = defineProps<{
  entry: LibraryEntry | null
  olderCopies: LibraryEntry[]
  /** Ids of the older copies a newer card already holds (safe to delete). */
  redundantIds: ReadonlySet<string>
  /** `${lineageId}:${commitId}` of every version already saved as its own card. */
  savedKeys: ReadonlySet<string>
}>()

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  pin: [versionId: string, n: number]
  keep: [entry: LibraryEntry]
  deploy: [entry: LibraryEntry]
  delete: [entry: LibraryEntry]
  deleteRedundant: [entries: LibraryEntry[]]
}>()

const { t } = useI18n({ useScope: 'global' })

const tab = ref<'versions' | 'copies'>('versions')
watch(() => props.entry?.id, () => { tab.value = 'versions' })

interface VersionRow {
  version: WidgetVersion
  n: number
  current: boolean
  saved: boolean
}

/** Newest first; numbered from the oldest, as the card's vN chip counts them. */
const versionRows = computed<VersionRow[]>(() => {
  const e = props.entry
  if (!e) return []
  const lineage = e.lineage?.id ?? ''
  return e.versions
    .map((version, i) => ({
      version,
      n: i + 1,
      current: version.id === e.activeVersionId,
      saved: props.savedKeys.has(`${lineage}:${commitIdOf(version)}`)
    }))
    .reverse()
})

const redundantHere = computed(() => props.olderCopies.filter((c) => props.redundantIds.has(c.id)))

function promptOf(v: WidgetVersion): string {
  if (v.provenance?.origin === 'manual') return t('library.org.manualEdit')
  return v.prompt?.trim() || t('library.org.manualEdit')
}

function ageOf(then: number | undefined): string {
  return then ? libraryAgeStamp(then) : ''
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="entry ? t('library.org.historyTitle', { title: entry.title }) : ''"
    :description="t('library.org.historyDescription')"
    :ui="{ content: 'sm:max-w-lg', body: 'p-0 sm:p-0' }"
  >
    <template #body>
      <div v-if="entry" class="flex max-h-[65vh] min-h-0 flex-col">
        <div v-if="olderCopies.length" class="flex shrink-0 gap-1 border-b border-default px-3 py-2">
          <UButton
            :label="t('library.org.versionsTab', { n: entry.versions.length })"
            size="xs"
            :color="tab === 'versions' ? 'primary' : 'neutral'"
            :variant="tab === 'versions' ? 'soft' : 'ghost'"
            data-testid="history-tab-versions"
            @click="tab = 'versions'"
          />
          <UButton
            :label="t('library.org.copiesTab', { n: olderCopies.length })"
            size="xs"
            :color="tab === 'copies' ? 'primary' : 'neutral'"
            :variant="tab === 'copies' ? 'soft' : 'ghost'"
            data-testid="history-tab-copies"
            @click="tab = 'copies'"
          />
        </div>

        <!-- The card's own versions -->
        <ul v-if="tab === 'versions'" class="min-h-0 flex-1 divide-y divide-default overflow-y-auto">
          <li
            v-for="row in versionRows"
            :key="row.version.id"
            class="flex items-start gap-2.5 px-3 py-2.5"
            data-testid="history-version"
          >
            <span class="history-chip mt-0.5">v{{ row.n }}</span>
            <div class="min-w-0 flex-1">
              <p class="line-clamp-2 text-xs text-highlighted">{{ promptOf(row.version) }}</p>
              <p class="mt-0.5 text-[11px] text-dimmed">
                {{ ageOf(row.version.createdAt) }}
                <span v-if="row.current" class="font-medium text-primary"> · {{ t('library.org.current') }}</span>
              </p>
            </div>
            <UButton
              :icon="row.saved ? 'i-lucide-bookmark-check' : 'i-lucide-bookmark-plus'"
              :label="row.saved ? t('library.org.versionAlreadySaved') : t('library.org.saveVersion')"
              size="xs"
              :color="row.saved ? 'neutral' : 'primary'"
              :variant="row.saved ? 'ghost' : 'soft'"
              :disabled="row.saved"
              class="shrink-0"
              data-testid="history-pin"
              @click="emit('pin', row.version.id, row.n)"
            />
          </li>
        </ul>

        <!-- Older automatic copies of this widget -->
        <div v-else class="flex min-h-0 flex-1 flex-col">
          <p class="shrink-0 px-3 pt-2.5 text-[11px] text-muted">{{ t('library.org.copiesHint') }}</p>
          <ul class="min-h-0 flex-1 divide-y divide-default overflow-y-auto">
            <li
              v-for="copy in olderCopies"
              :key="copy.id"
              class="flex items-center gap-2.5 px-3 py-2"
              data-testid="history-copy"
            >
              <span class="history-chip">v{{ copy.versions.length }}</span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-xs text-highlighted">{{ copy.title }}</p>
                <p class="text-[11px] text-dimmed">
                  {{ ageOf(copy.updatedAt ?? copy.createdAt) }}
                  <span v-if="redundantIds.has(copy.id)"> · {{ t('library.org.includedInCurrent') }}</span>
                </p>
              </div>
              <UTooltip :text="t('library.org.keepCopy')">
                <UButton
                  icon="i-lucide-bookmark-plus"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  square
                  :aria-label="t('library.org.keepCopy')"
                  data-testid="history-keep"
                  @click="emit('keep', copy)"
                />
              </UTooltip>
              <UButton
                icon="i-lucide-plus"
                size="xs"
                color="neutral"
                variant="ghost"
                square
                :aria-label="t('library.addCopyToCanvas')"
                @click="emit('deploy', copy)"
              />
              <UButton
                icon="i-lucide-trash-2"
                size="xs"
                color="error"
                variant="ghost"
                square
                :aria-label="t('library.deleteSavedWidget')"
                data-testid="history-delete-copy"
                @click="emit('delete', copy)"
              />
            </li>
          </ul>
          <div v-if="redundantHere.length" class="shrink-0 border-t border-default px-3 py-2">
            <UButton
              icon="i-lucide-eraser"
              :label="t('library.org.deleteRedundant', { n: redundantHere.length }, redundantHere.length)"
              size="xs"
              color="error"
              variant="soft"
              block
              data-testid="history-delete-redundant"
              @click="emit('deleteRedundant', redundantHere)"
            />
          </div>
        </div>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.history-chip {
  display: inline-flex;
  min-width: 1.9rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 0.25rem;
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  padding: 0.05rem 0.3rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 650;
  color: var(--ui-primary);
}
</style>
