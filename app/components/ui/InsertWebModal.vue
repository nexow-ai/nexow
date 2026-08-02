<script setup lang="ts">
// "Insert web page" — type a URL, get a live website in a widget box.
//
// The one place a person ASKS for a web element, and therefore the one place the
// entitlement is explained rather than merely enforced. Free accounts still see
// the entry in the toolbar and the canvas menu and still get this dialog; what
// they get inside it is what the feature is and what it costs, with a button that
// goes there. A lock that is invisible teaches nobody anything, and a lock with no
// exit is a dead end (see components/themes/TierGate.vue).
//
// Placement comes in with the request: the context menu knows where the pointer
// was and lands the box there; the toolbar doesn't and lets the layout choose.

const { t } = useI18n({ useScope: 'global' })
const { open, request, close } = useInsertWebModal()
const { canInsert, planName, promptUpgrade } = useWebEmbedAccess()

const url = ref('')
const error = ref('')
const busy = ref(false)

const requiredPlan = computed(() => planName('insert'))

watch(open, (isOpen) => {
  if (!isOpen) return
  url.value = ''
  error.value = ''
  busy.value = false
})

/** Type "example.com" and mean it. A bare host is what people write; https is what
 *  the embed gate requires, so fill it in rather than refusing over a missing prefix.
 *  An explicit `scheme://` is left alone — including `http://`, which is then rejected
 *  by name instead of being silently upgraded to a page the user didn't ask for. */
function normalizeTyped(raw: string): string {
  const text = raw.trim()
  if (!text) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
}

async function submit(): Promise<void> {
  if (busy.value) return
  if (!canInsert.value) {
    promptUpgrade()
    return
  }
  const candidate = normalizeTyped(url.value)
  if (!candidate) {
    error.value = t('widget.web.urlRequired')
    return
  }
  busy.value = true
  error.value = ''
  try {
    // Resolved here rather than in setup: this component is mounted at the app root,
    // on every route including the public profile pages, and reaching for the canvas
    // state there would load a workspace nobody asked for.
    const { addWebWidget } = useDashboards()
    const id = await addWebWidget(
      { url: candidate, ...(request.value.at ? { at: request.value.at } : {}) },
      request.value.dashboardId ?? undefined
    )
    // null means the screen refused it — locked, or gone since the menu opened.
    if (!id) {
      error.value = t('widget.web.screenLocked')
      return
    }
    close()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('widget.web.title')"
    :description="t('widget.web.description')"
  >
    <template #body>
      <div v-if="canInsert" class="flex flex-col gap-2">
        <UFormField :label="t('widget.web.urlLabel')" name="url">
          <UInput
            v-model="url"
            type="url"
            inputmode="url"
            autocomplete="off"
            spellcheck="false"
            :placeholder="t('widget.web.urlPlaceholder')"
            size="sm"
            class="w-full"
            autofocus
            @keydown.enter.prevent="submit"
          />
        </UFormField>
        <p class="text-xs leading-5 text-dimmed">{{ t('widget.web.urlHint') }}</p>
        <p v-if="error" class="text-xs leading-5 text-red-500">{{ error }}</p>
      </div>

      <div v-else class="flex flex-col items-center gap-3 py-2 text-center">
        <ThemesTierMark tier="supporter" :size="28" />
        <p class="text-sm font-semibold text-highlighted">
          {{ t('widget.web.lockedTitle', { tier: requiredPlan }) }}
        </p>
        <p class="max-w-[24rem] text-xs leading-5 text-muted">
          {{ t('widget.web.lockedBody') }}
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          :label="t('widget.web.cancel')"
          color="neutral"
          variant="ghost"
          size="sm"
          :disabled="busy"
          @click="close()"
        />
        <UButton
          v-if="canInsert"
          :label="t('widget.web.add')"
          icon="i-lucide-globe"
          color="primary"
          size="sm"
          :loading="busy"
          @click="submit()"
        />
        <UButton
          v-else
          :label="t('widget.web.seePlans')"
          icon="i-lucide-sparkles"
          color="primary"
          size="sm"
          @click="promptUpgrade()"
        />
      </div>
    </template>
  </UiModal>
</template>
