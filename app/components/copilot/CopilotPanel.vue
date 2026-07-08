<script setup lang="ts">
// The Copilot side panel: an AI chat built from Nuxt UI's Chat components
// (UChatPalette / UChatMessages / UChatPrompt / UChatPromptSubmit). The chat is a
// MOCK — every reply is "Coming soon" (see useCopilot) — but the surface is
// complete: staged image/data attachments, manual upload, a model picker, copy and
// stop/regenerate. Attachments arrive either from the composer's paperclip or from
// a widget's "Send image / data to Copilot" context-menu items.
//
// The <aside> shell (width-collapse "drawer", resize handle, overlay/push tinting)
// mirrors BotsPanel so Copilot behaves like every other panel.
import type { CopilotPart } from '~/composables/copilot/useCopilot'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { notify } from '~/utils/notify'

const { copilotOpen } = useCopilotPanel()
const { widthFor, panelOverlay, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('copilot')
const copilot = useCopilot()
const { messages, status, pending, isEmpty } = copilot
const { t } = useI18n()

const input = ref('')

function onSubmit() {
  copilot.send(input.value)
  input.value = ''
}

// Decorative model picker — the chat is a mock, so this only dresses the UI.
const models = [
  { label: 'Claude Opus 4.8', value: 'claude-opus-4-8' },
  { label: 'Claude Sonnet 5', value: 'claude-sonnet-5' },
  { label: 'Claude Haiku 4.5', value: 'claude-haiku-4-5' }
]
const model = ref('claude-opus-4-8')

// Manual attach: a hidden file input driven by the paperclip button.
const fileInput = ref<HTMLInputElement | null>(null)
function pickFiles() {
  fileInput.value?.click()
}
async function onFilesPicked(e: Event) {
  const el = e.target as HTMLInputElement
  if (el.files?.length) await copilot.attachFiles(el.files)
  el.value = '' // reset so the same file can be re-selected
}

// Copy an assistant reply's text to the clipboard. `message` is the UIMessage-shaped
// object from ChatMessages (typed loosely here — our parts are a superset).
async function copyMessage(_e: MouseEvent, message: any) {
  const text = ((message?.parts ?? []) as CopilotPart[])
    .filter((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')
    .map(p => p.text)
    .join('\n\n')
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    notify({ level: 'success', title: t('copilot.copied') })
  }
  catch {
    notify({ level: 'error', title: t('copilot.copyError') })
  }
}

const assistantOptions = computed(() => ({
  avatar: { icon: COPILOT_ICON },
  actions: [{ label: t('copilot.copy'), icon: 'i-lucide-copy', onClick: copyMessage }]
}))

const examples = computed(() => [
  t('copilot.example1'),
  t('copilot.example2'),
  t('copilot.example3')
])
function useExample(text: string) {
  input.value = text
}
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      panelOverlay ? 'bg-default/80 backdrop-blur' : 'bg-default',
      copilotOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: copilotOpen ? widthFor('copilot') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'copilot'" />
    <UiPanelInfoMenu :panel-id="'copilot'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('copilot') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon :name="COPILOT_ICON" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('copilot.title') }}</span>
          <UBadge :label="$t('copilot.soon')" color="primary" variant="subtle" size="sm" />
        </div>
        <div class="flex items-center gap-0.5">
          <UButton
            v-if="!isEmpty"
            icon="i-lucide-eraser"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('copilot.clearChat')"
            @click="copilot.clearConversation()"
          />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('copilot.close')"
            @click="copilotOpen = false"
          />
        </div>
      </header>

      <UChatPalette class="min-h-0 flex-1">
        <!-- Empty state -->
        <div v-if="isEmpty" class="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
          <div class="flex size-12 items-center justify-center rounded-full bg-primary/10">
            <UIcon :name="COPILOT_ICON" class="size-6 text-primary" />
          </div>
          <div class="space-y-1">
            <p class="text-sm font-semibold text-highlighted">{{ $t('copilot.emptyTitle') }}</p>
            <p class="text-xs text-muted">{{ $t('copilot.emptyBody') }}</p>
          </div>
          <div class="flex flex-wrap justify-center gap-1.5">
            <UButton
              v-for="(ex, i) in examples"
              :key="i"
              :label="ex"
              color="neutral"
              variant="subtle"
              size="xs"
              @click="useExample(ex)"
            />
          </div>
        </div>

        <!-- Conversation -->
        <UChatMessages
          v-else
          :messages="(messages as any)"
          :status="status"
          :assistant="assistantOptions"
          :user="{ variant: 'soft' }"
          should-auto-scroll
        >
          <template #content="{ message }">
            <template v-for="(part, i) in (message.parts as CopilotPart[])" :key="i">
              <p v-if="part.type === 'text'" class="whitespace-pre-wrap">{{ part.text }}</p>
              <CopilotAttachment v-else class="my-1" :attachment="part.attachment" variant="card" />
            </template>
          </template>
        </UChatMessages>

        <template #prompt>
          <!-- Staged attachments -->
          <div v-if="pending.length" class="flex flex-wrap gap-1.5 px-1 pb-1.5">
            <CopilotAttachment
              v-for="att in pending"
              :key="att.id"
              :attachment="att"
              variant="chip"
              removable
              @remove="copilot.removeAttachment(att.id)"
            />
          </div>

          <UChatPrompt
            v-model="input"
            variant="subtle"
            :autofocus="false"
            :submit-on-enter="false"
            :placeholder="$t('copilot.placeholder')"
            class="px-4"
            @submit="onSubmit"
          >
            <template #footer>
              <div class="flex items-center gap-1">
                <UTooltip :text="$t('copilot.attach')">
                  <UButton
                    icon="i-lucide-paperclip"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    square
                    :aria-label="$t('copilot.attach')"
                    @click="pickFiles"
                  />
                </UTooltip>
                <USelect
                  v-model="model"
                  :items="models"
                  value-key="value"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-sparkles"
                />
              </div>
              <UChatPromptSubmit
                :status="status"
                color="neutral"
                size="xs"
                :ui="{ base: 'py-0.5 px-1.5 min-h-0' }"
                @stop="copilot.stop()"
                @reload="copilot.regenerate()"
              >
                <template v-if="status === 'ready'" #leading />
                <span v-if="status === 'ready'" class="flex items-center gap-0.5">
                  <UKbd value="ctrl" size="sm" />
                  <UKbd value="enter" size="sm" />
                </span>
              </UChatPromptSubmit>
            </template>
          </UChatPrompt>

          <input
            ref="fileInput"
            type="file"
            class="hidden"
            multiple
            accept="image/*,.json,.csv,.txt,application/json,text/csv,text/plain"
            @change="onFilesPicked"
          >
        </template>
      </UChatPalette>
    </div>
  </aside>
</template>
