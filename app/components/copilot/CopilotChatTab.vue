<script setup lang="ts">
import type { CopilotPart } from '~/composables/copilot/useCopilot'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { notify } from '~/utils/notify'

const copilot = useCopilot()
const { messages, status, pending, isEmpty } = copilot
const { promptLanding } = useCopilotTransfer()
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
  el.value = ''
}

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
  <UChatPalette class="h-full">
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
      <div
        data-copilot-prompt
        class="rounded-xl transition-shadow duration-300"
        :class="promptLanding ? 'copilot-prompt-land' : ''"
      >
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
      </div>
    </template>
  </UChatPalette>
</template>

<style scoped>
.copilot-prompt-land {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ui-primary) 55%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .copilot-prompt-land {
    box-shadow: none;
  }
}
</style>
