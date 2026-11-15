<script setup lang="ts">
// "Find a widget" (⌘K / Ctrl+K): every widget on every screen of every
// workspace, found by a few letters of its name — accents and capitals
// ignored — and one Enter away. Choosing a widget goes to its workspace and
// screen and rings it (focusWidget), the way the phone's library search
// turns to the right page and pulses the icon.
import { COLLAB_WORKSPACE_ID } from '~/composables/widgets/useDashboards'
import { finderEntries, searchWidgets, type FinderHit } from '~/widgets/widgetFinder'
import { widgetGlyph } from '~/widgets/widgetGlyph'

const open = useWidgetFinderOpen()
const { workspaces, activeWorkspaceId, setActiveWorkspace, focusWidget, addWidget } = useDashboards()
const nuxtApp = useNuxtApp()

const query = ref('')
const cursor = ref(0)
const input = ref<{ inputRef?: HTMLInputElement } | null>(null)

const own = computed(() => workspaces.value.filter((ws) => ws.id !== COLLAB_WORKSPACE_ID))

/** Before a letter is typed: the screen in view first, then the rest. */
const initial = computed(() => {
  const all = finderEntries(own.value)
  const here = all.filter((h) => h.workspaceId === activeWorkspaceId.value)
  const there = all.filter((h) => h.workspaceId !== activeWorkspaceId.value)
  return [...here, ...there].slice(0, 12).map((h) => ({ ...h, score: 0 }))
})

const hits = computed<FinderHit[]>(() =>
  query.value.trim() ? searchWidgets(own.value, query.value) : initial.value
)

watch(query, () => { cursor.value = 0 })
watch(open, (v) => {
  if (!v) return
  query.value = ''
  cursor.value = 0
  nextTick(() => input.value?.inputRef?.focus())
})

function choose(hit: FinderHit | undefined) {
  if (!hit) return
  open.value = false
  const switchingWorkspace = hit.workspaceId !== activeWorkspaceId.value
  if (switchingWorkspace) setActiveWorkspace(hit.workspaceId)
  // The workspace slides in first; ringing the box mid-slide would be missed.
  setTimeout(() => focusWidget(hit.dashboardId, hit.widgetId), switchingWorkspace ? 350 : 0)
}

/** Nothing has that name: a new widget on the screen in view, with what was
 *  typed waiting in its prompt. */
function create() {
  const text = query.value.trim()
  open.value = false
  const id = addWidget()
  if (!id || !text) return
  nuxtApp.runWithContext(() => useWidgetDraft(() => id).set(text))
  focusWidget(activeDashboardId(), id)
}

function activeDashboardId(): string {
  const ws = workspaces.value.find((w) => w.id === activeWorkspaceId.value)
  return ws?.activeDashboardId ?? ''
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    cursor.value = Math.min(cursor.value + 1, Math.max(0, hits.value.length - 1))
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    cursor.value = Math.max(cursor.value - 1, 0)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (hits.value.length) choose(hits.value[cursor.value])
    else if (query.value.trim()) create()
  }
}

/** The title with the typed words in bold, so the eye sees why it matched. */
function parts(title: string): { text: string, bold: boolean }[] {
  const words = query.value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/\s+/).filter(Boolean)
  if (!words.length) return [{ text: title, bold: false }]
  const plain = title.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  // NFD then stripping marks keeps one char per char for Latin text.
  const bold = new Array(title.length).fill(false)
  if (plain.length === title.length) {
    for (const w of words) {
      const at = plain.indexOf(w)
      if (at >= 0) for (let i = at; i < at + w.length; i++) bold[i] = true
    }
  }
  const out: { text: string, bold: boolean }[] = []
  for (let i = 0; i < title.length;) {
    let j = i
    while (j < title.length && bold[j] === bold[i]) j++
    out.push({ text: title.slice(i, j), bold: bold[i] })
    i = j
  }
  return out
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="$t('library.finder.title')"
    :description="$t('library.finder.description')"
    :ui="{ content: 'sm:max-w-xl', body: 'p-0 sm:p-0' }"
  >
    <template #body>
      <div class="flex flex-col" @keydown="onKey">
        <div class="border-b border-default p-3">
          <UInput
            ref="input"
            v-model="query"
            icon="i-lucide-search"
            size="lg"
            variant="none"
            class="w-full"
            autocomplete="off"
            :placeholder="$t('library.finder.placeholder')"
            :aria-label="$t('library.finder.placeholder')"
          />
        </div>

        <p class="px-4 pt-3 pb-1 text-xs font-medium text-muted" aria-live="polite">
          {{
            query.trim()
              ? $t('library.finder.count', { n: hits.length }, hits.length)
              : $t('library.finder.recent')
          }}
        </p>

        <ul v-if="hits.length" class="max-h-[60vh] overflow-y-auto px-2 pb-2" role="listbox">
          <li
            v-for="(hit, i) in hits"
            :key="hit.widgetId"
            role="option"
            :aria-selected="i === cursor"
            class="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5"
            :class="i === cursor ? 'bg-elevated' : 'hover:bg-elevated/60'"
            @mouseenter="cursor = i"
            @click="choose(hit)"
          >
            <UIcon :name="widgetGlyph(hit.title) ?? 'i-lucide-box'" class="size-5 shrink-0 text-muted" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm text-highlighted">
                <span v-for="(p, k) in parts(hit.title)" :key="k" :class="p.bold ? 'font-semibold' : ''">{{ p.text }}</span>
              </p>
              <p class="truncate text-xs text-muted">{{ hit.location }}</p>
            </div>
            <UKbd v-if="i === cursor" value="enter" />
          </li>
        </ul>

        <div v-else-if="query.trim()" class="flex flex-col items-center gap-2 px-6 pt-8 pb-10 text-center">
          <UIcon name="i-lucide-search-x" class="size-8 text-muted" />
          <p class="text-sm font-medium text-highlighted">{{ $t('library.finder.none', { query: query.trim() }) }}</p>
          <p class="text-sm text-muted">{{ $t('library.finder.createHint') }}</p>
          <UButton
            class="mt-2"
            icon="i-lucide-wand-sparkles"
            :label="$t('library.finder.create', { query: query.trim() })"
            @click="create"
          />
        </div>

        <p v-else class="px-6 pt-6 pb-10 text-center text-sm text-muted">
          {{ $t('library.finder.empty') }}
        </p>
      </div>
    </template>
  </UiModal>
</template>
