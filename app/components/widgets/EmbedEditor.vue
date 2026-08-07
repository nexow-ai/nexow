<script setup lang="ts">
// "Edit widget" for a website widget: the URL field it was created with, not the
// AI builder.
//
// The "Insert website" tile writes a fixed module whose only variable is the URL
// (see utils/dashboard/embedWidget). Sending its owner to the prompt composer to
// change that URL meant asking a language model to rewrite code it never wrote,
// which is slow, costs tokens and can come back different. So View.vue routes the
// prompt view of such a widget here instead — and keeps a way through to the
// builder for anyone who actually wants to turn it into something else.
import { computed, nextTick, onMounted, ref } from 'vue'
import { embedWidgetCode, embedWidgetTitle, parseEmbedUrl, type EmbedWidgetInput } from '~/utils/dashboard/embedWidget'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'

const props = defineProps<{ widgetId: string; embed: EmbedWidgetInput }>()

const emit = defineEmits<{
  /** A new version landed — the host reloads the running code and shows it. */
  saved: []
  /** Leave the URL field as-is and show the running website again. */
  cancel: []
  /** Hand this widget to the AI builder after all. */
  'open-builder': []
  /** The title changed with the site — the box header follows. */
  rename: [title: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const webAccess = useWebEmbedAccess()
const requiredWebPlan = computed(() => webAccess.planName('insert'))
const versions = useWidgetVersions(() => props.widgetId)

const url = ref(props.embed.url)
const error = ref('')
const saving = ref(false)
const inputEl = ref<HTMLInputElement | null>(null)

// The record has to be in hand before saveCode can tell a change from a no-op and
// parent the new version correctly (it compares against, and descends from, the
// active version) — so a save that beats the read waits for it. Read on mount, not
// in setup: the store is IndexedDB, which does not exist during SSR.
let loaded: Promise<unknown> = Promise.resolve()

onMounted(() => {
  loaded = versions.refresh()
  void nextTick(() => {
    inputEl.value?.focus()
    inputEl.value?.select()
  })
})

async function save() {
  if (saving.value) return
  if (!webAccess.canInsert.value) {
    webAccess.promptUpgrade()
    return
  }
  const next = parseEmbedUrl(url.value)
  if (!next) {
    error.value = t('widget.emptyHeroEmbedInvalid')
    return
  }
  error.value = ''
  // Retitling follows the site, but only while the title still IS the site: a
  // widget its owner renamed by hand keeps that name.
  const current = props.embed.title ?? ''
  const renamed = !!current && current !== embedWidgetTitle(props.embed.url)
  const title = renamed ? current : embedWidgetTitle(next)
  saving.value = true
  try {
    await loaded
    const result = await versions.saveCode(embedWidgetCode({ url: next, title }), { prompt: `Embed: ${next}` })
    // A null result means nothing changed (same URL typed back) — still leave the
    // form, since the user asked for this site and this site is what is running.
    if (!result?.savedVersion) {
      emit('cancel')
      return
    }
    if (!renamed) emit('rename', title)
    emit('saved')
  } finally {
    saving.value = false
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault()
    void save()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    emit('cancel')
  }
}
</script>

<template>
  <div class="flex h-full w-full flex-col items-center justify-center gap-3 overflow-y-auto px-4 py-4 text-center">
    <div class="flex flex-col items-center gap-1">
      <UIcon name="i-lucide-globe" class="size-5 text-dimmed" />
      <h3 class="text-sm font-semibold tracking-tight text-highlighted">
        {{ $t('widget.embedEditTitle') }}
      </h3>
    </div>

    <div class="flex w-full max-w-[16rem] flex-col gap-1.5">
      <template v-if="webAccess.canInsert.value">
        <input
          ref="inputEl"
          v-model="url"
          type="url"
          inputmode="url"
          autocomplete="off"
          :placeholder="$t('widget.emptyHeroEmbedPlaceholder')"
          :aria-label="$t('widget.embedEditTitle')"
          :disabled="saving"
          class="w-full rounded-lg border border-default bg-elevated/40 px-2.5 py-1.5 text-xs text-highlighted outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          @keydown="onKeydown"
        >
        <p v-if="error" class="text-left text-[11px] text-error">{{ error }}</p>
        <div class="flex items-center justify-end gap-1.5">
          <button
            type="button"
            class="rounded-full px-2.5 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            :disabled="saving"
            @click="emit('cancel')"
          >
            {{ $t('widget.emptyHeroEmbedCancel') }}
          </button>
          <button
            type="button"
            class="rounded-full bg-primary px-3 py-1 text-[11px] font-medium text-inverted transition-colors hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-50"
            :disabled="saving"
            @click="save"
          >
            {{ $t('widget.embedEditSave') }}
          </button>
        </div>
      </template>

      <!-- Locked (downgraded since the widget was made): the site keeps running,
           but changing it is the paid action, so say what it costs. -->
      <div v-else class="flex flex-col items-center gap-2 py-1 text-center">
        <ThemesTierMark tier="supporter" :size="22" />
        <p class="text-xs font-semibold text-highlighted">
          {{ $t('widget.emptyHeroEmbedLockedTitle', { tier: requiredWebPlan }) }}
        </p>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="rounded-full px-2.5 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            @click="emit('cancel')"
          >
            {{ $t('widget.emptyHeroEmbedCancel') }}
          </button>
          <button
            type="button"
            class="rounded-full bg-primary px-3 py-1 text-[11px] font-medium text-inverted transition-colors hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            @click="webAccess.promptUpgrade()"
          >
            {{ $t('widget.emptyHeroEmbedSeePlans') }}
          </button>
        </div>
      </div>
    </div>

    <button
      type="button"
      class="flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :disabled="saving"
      @click="emit('open-builder')"
    >
      <UIcon name="i-lucide-wand-sparkles" class="size-3.5" />
      {{ $t('widget.embedEditBuilder') }}
    </button>
  </div>
</template>
