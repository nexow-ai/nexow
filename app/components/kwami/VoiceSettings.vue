<script setup lang="ts">
// How Kwami sounds and listens — kwami.io's Voice + Enhancements panels, for a voice that
// runs on the OpenAI Realtime API (or the browser's own speech).
import { creditsForElevenChars, creditsForVoiceMinutes } from '~/codegen/credits'
import { browserSpeechSupport } from '~/kwami/voice/connections'
import { pickVoiceEngine } from '~/kwami/voice/engines'
import { ELEVEN_VOICES, OPENAI_VOICES, RECOMMENDED_VOICES, VOICE_PERSONAS, VOICE_SPEED_MAX, VOICE_SPEED_MIN, voiceLabel, voiceSampleUrl, type KwamiVoiceId } from '~/kwami/voice/voicePersonas'
import { VOICE_IDLE_MINUTES, VOICE_INSTRUCTIONS_MAX, VOICE_LANGUAGES } from '~/kwami/voice/voiceSettings'
import { isCloudMode } from '~/sync/mode'

const { t } = useI18n({ useScope: 'global' })
const { voiceSettings, patchVoice, setPersona, editVoice } = useKwamiVoiceSettings()
const voice = useKwamiVoice()
const { isPlatform } = useAiModel('copilot')
const { runtimeConnFor } = useConnections()

const support = import.meta.client ? browserSpeechSupport() : { stt: false, tts: false }
const hasKey = computed(() => {
  const c = runtimeConnFor('openai')
  return !!c?.apiKey && !c.credentialsUnavailable
})
const pick = computed(() => pickVoiceEngine({
  mode: isPlatform.value ? 'platform' : 'private',
  cloud: isCloudMode(),
  hasOpenAiKey: hasKey.value,
  preference: voiceSettings.value.engine,
  browserStt: support.stt,
  browserTts: support.tts
}))
const engineText = computed(() => {
  const p = pick.value
  return p.engine === 'unavailable' ? t(`kwami.voice.engineUnavailable.${p.reason}`) : t(`kwami.voice.engines.${p.engine}`)
})
const perMinute = creditsForVoiceMinutes(1)
const elevenPer1k = creditsForElevenChars(1000)

const engineItems = computed(() => (['auto', 'openai', 'browser'] as const).map((v) => ({ value: v, label: t(`kwami.voice.enginePref.${v}`) })))
const languageItems = computed(() => VOICE_LANGUAGES.map((v) => ({ value: v, label: t(`kwami.voice.languages.${v}`) })))

// Preview: the shipped sample for an OpenAI voice, the OS voice live for the browser engine.
let preview: HTMLAudioElement | null = null
const previewing = ref<string | null>(null)
function playSample(id: KwamiVoiceId) {
  preview?.pause()
  if (previewing.value === id) {
    previewing.value = null
    return
  }
  preview = new Audio(voiceSampleUrl(id))
  previewing.value = id
  preview.onended = preview.onerror = () => {
    previewing.value = null
  }
  void preview.play().catch(() => {
    previewing.value = null
  })
}

/** The stored setting keeps '' for "the system's default voice", but a Select item may
 *  not carry '' (it means "no selection" there), so the option uses this stand-in. */
const SYSTEM_VOICE = '__system__'
const browserVoices = ref<{ value: string, label: string }[]>([])
function loadBrowserVoices() {
  if (!import.meta.client || !('speechSynthesis' in window)) return
  browserVoices.value = [
    { value: SYSTEM_VOICE, label: t('kwami.voice.systemDefault') },
    ...window.speechSynthesis.getVoices().map((v) => ({ value: v.voiceURI, label: `${v.name} (${v.lang})` }))
  ]
}
function previewBrowserVoice() {
  if (!('speechSynthesis' in window)) return
  const u = new SpeechSynthesisUtterance(t('kwami.voice.sample'))
  const v = window.speechSynthesis.getVoices().find((x) => x.voiceURI === voiceSettings.value.browserVoice)
  if (v) u.voice = v
  u.rate = voiceSettings.value.speed
  window.speechSynthesis.cancel()
  window.speechSynthesis.speak(u)
}
onMounted(() => {
  loadBrowserVoices()
  if (import.meta.client && 'speechSynthesis' in window) window.speechSynthesis.addEventListener?.('voiceschanged', loadBrowserVoices)
})
onBeforeUnmount(() => {
  preview?.pause()
  if (import.meta.client && 'speechSynthesis' in window) window.speechSynthesis.removeEventListener?.('voiceschanged', loadBrowserVoices)
})

// `value: number`, not the preset union: the select's model is the stored setting, which is
// typed as a plain number (voiceSettings validates it against the presets on read).
const idleItems = computed(() => VOICE_IDLE_MINUTES.map((n): { value: number, label: string } => ({
  value: n,
  label: n === 0 ? t('kwami.voice.idle.never') : t('kwami.voice.idle.minutes', { n })
})))

// "Hey Nexow": device-local and off by default; the toggle is the click the browser may
// ask for the microphone on.
const wake = useKwamiWakeWord()
const wakeNote = computed(() => {
  if (!wake.supported) return t('kwami.voice.wake.unsupported')
  switch (wake.state.value) {
    case 'armed': return t('kwami.voice.wake.armed')
    case 'denied': return t('kwami.voice.wake.denied')
    case 'failed': return t('kwami.voice.wake.failed')
    default: return ''
  }
})
</script>

<template>
  <KwamiSection id="voice" icon="i-lucide-audio-lines" :title="t('kwami.voice.title')" :description="t('kwami.voice.desc')" default-open>
    <div class="flex flex-col gap-3">
      <div class="flex items-start gap-2 rounded-lg bg-elevated/60 p-2 text-[11px]">
        <UIcon :name="pick.engine === 'unavailable' ? 'i-lucide-circle-alert' : 'i-lucide-radio'" class="mt-0.5 size-3.5 shrink-0" :class="pick.engine === 'unavailable' ? 'text-warning' : 'text-primary'" />
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="text-default">{{ engineText }}</span>
          <span v-if="pick.engine === 'platform'" class="text-dimmed">{{ t('kwami.voice.price', { credits: perMinute }) }}</span>
          <span v-if="voice.active.value" class="text-dimmed">{{ t('kwami.voice.appliesNextTime') }}</span>
        </div>
      </div>

      <UFormField :label="t('kwami.voice.engine')" size="xs">
        <USelect :model-value="voiceSettings.engine" :items="engineItems" size="xs" class="w-full" @update:model-value="(v) => patchVoice({ engine: v as 'auto' | 'openai' | 'browser' })" />
      </UFormField>

      <template v-if="pick.engine !== 'browser'">
        <div class="flex flex-col gap-1.5">
          <span class="text-[10px] text-dimmed">{{ t('kwami.voice.personas') }}</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="p in VOICE_PERSONAS"
              :key="p.id"
              type="button"
              class="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] ring-1 ring-inset transition-colors"
              :class="voiceSettings.personaId === p.id ? 'bg-primary/10 text-highlighted ring-primary/50' : 'bg-elevated/50 text-default ring-default hover:bg-elevated'"
              :aria-pressed="voiceSettings.personaId === p.id"
              @click="setPersona(p.id)"
            >
              <UIcon :name="p.icon" class="size-3" />{{ t(`kwami.voice.persona.${p.id}`) }}
            </button>
            <span
              v-if="voiceSettings.personaId === 'custom'"
              class="rounded-md bg-primary/10 px-2 py-1 text-[11px] text-highlighted ring-1 ring-inset ring-primary/50"
            >{{ t('kwami.voice.persona.custom') }}</span>
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <span class="text-[10px] text-dimmed">{{ t('kwami.voice.voices') }}</span>
          <div class="grid grid-cols-2 gap-1.5">
            <div
              v-for="id in OPENAI_VOICES"
              :key="id"
              class="flex items-center gap-1 rounded-md ring-1 ring-inset transition-colors"
              :class="voiceSettings.voice === id ? 'bg-primary/10 ring-primary/50' : 'bg-elevated/50 ring-default hover:bg-elevated'"
            >
              <button
                type="button"
                class="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-xs"
                :class="voiceSettings.voice === id ? 'text-highlighted' : 'text-default'"
                :aria-pressed="voiceSettings.voice === id"
                @click="editVoice({ voice: id })"
              >
                {{ voiceLabel(id) }}
                <UIcon v-if="RECOMMENDED_VOICES.has(id)" name="i-lucide-star" class="ml-0.5 inline size-2.5 align-[0px] text-warning" :title="t('kwami.voice.recommended')" />
              </button>
              <UButton
                :icon="previewing === id ? 'i-lucide-square' : 'i-lucide-play'"
                color="neutral"
                variant="ghost"
                size="3xs"
                square
                class="mr-0.5"
                :aria-label="t('kwami.voice.preview', { voice: voiceLabel(id) })"
                @click="playSample(id)"
              />
            </div>
          </div>
        </div>

        <div v-if="pick.engine === 'platform'" class="flex flex-col gap-1.5">
          <span class="text-[10px] text-dimmed">{{ t('kwami.voice.elevenVoices') }} · {{ t('kwami.voice.elevenPrice', { credits: elevenPer1k }) }}</span>
          <div class="grid grid-cols-2 gap-1.5">
            <div
              v-for="v in ELEVEN_VOICES"
              :key="v.id"
              class="flex items-center gap-1 rounded-md ring-1 ring-inset transition-colors"
              :class="voiceSettings.voice === v.id ? 'bg-primary/10 ring-primary/50' : 'bg-elevated/50 ring-default hover:bg-elevated'"
              :title="v.paid ? t('kwami.voice.elevenPaid') : undefined"
            >
              <button
                type="button"
                class="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-xs"
                :class="voiceSettings.voice === v.id ? 'text-highlighted' : 'text-default'"
                :aria-pressed="voiceSettings.voice === v.id"
                @click="editVoice({ voice: v.id })"
              >
                {{ v.name }}<span v-if="v.language" class="ml-1 text-[9px] uppercase text-dimmed">{{ v.language.slice(0, 2) }}</span>
              </button>
              <UButton
                :icon="previewing === v.id ? 'i-lucide-square' : 'i-lucide-play'"
                color="neutral"
                variant="ghost"
                size="3xs"
                square
                class="mr-0.5"
                :aria-label="t('kwami.voice.preview', { voice: v.name })"
                @click="playSample(v.id)"
              />
            </div>
          </div>
        </div>

        <UFormField :label="t('kwami.voice.delivery')" :hint="`${voiceSettings.instructions.length}/${VOICE_INSTRUCTIONS_MAX}`" size="xs">
          <UTextarea
            :model-value="voiceSettings.instructions"
            :maxlength="VOICE_INSTRUCTIONS_MAX"
            :rows="2"
            autoresize
            size="xs"
            class="w-full"
            @update:model-value="(v: string) => editVoice({ instructions: v })"
          />
        </UFormField>
      </template>

      <div v-else class="flex items-end gap-2">
        <UFormField :label="t('kwami.voice.systemVoice')" size="xs" class="min-w-0 flex-1">
          <USelect :model-value="voiceSettings.browserVoice || SYSTEM_VOICE" :items="browserVoices" size="xs" class="w-full" @update:model-value="(v) => patchVoice({ browserVoice: v === SYSTEM_VOICE ? '' : String(v) })" />
        </UFormField>
        <UButton icon="i-lucide-play" color="neutral" variant="outline" size="xs" square :aria-label="t('kwami.voice.preview', { voice: '' })" @click="previewBrowserVoice()" />
      </div>

      <KwamiSlider
        :label="t('kwami.voice.speed')"
        :model-value="voiceSettings.speed"
        :limit="{ min: VOICE_SPEED_MIN, max: VOICE_SPEED_MAX, step: 0.05 }"
        unit="×"
        @update:model-value="(v: number) => editVoice({ speed: v })"
      />

      <UFormField :label="t('kwami.voice.language')" size="xs">
        <USelect :model-value="voiceSettings.language" :items="languageItems" size="xs" class="w-full" @update:model-value="(v) => patchVoice({ language: v as typeof voiceSettings.language })" />
      </UFormField>

      <div class="flex flex-col gap-1.5">
        <span class="text-[10px] text-dimmed">{{ t('kwami.voice.replies') }}</span>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            v-for="r in (['quick', 'chat'] as const)"
            :key="r"
            type="button"
            class="rounded-md px-2 py-1.5 text-left ring-1 ring-inset transition-colors"
            :class="voiceSettings.replyModel === r ? 'bg-primary/10 ring-primary/50' : 'bg-elevated/50 ring-default hover:bg-elevated'"
            :aria-pressed="voiceSettings.replyModel === r"
            @click="patchVoice({ replyModel: r })"
          >
            <span class="block text-xs" :class="voiceSettings.replyModel === r ? 'text-highlighted' : 'text-default'">{{ t(`kwami.voice.reply.${r}`) }}</span>
            <span class="block text-[10px] text-dimmed">{{ t(`kwami.voice.reply.${r}Desc`) }}</span>
          </button>
        </div>
      </div>

      <div v-if="pick.engine !== 'browser'" class="flex flex-col gap-1.5">
        <span class="text-[10px] text-dimmed">{{ t('kwami.voice.modeLabel') }}</span>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            v-for="m in (['handsFree', 'pushToTalk'] as const)"
            :key="m"
            type="button"
            class="rounded-md px-2 py-1.5 text-left text-xs ring-1 ring-inset transition-colors"
            :class="voiceSettings.mode === m ? 'bg-primary/10 text-highlighted ring-primary/50' : 'bg-elevated/50 text-default ring-default hover:bg-elevated'"
            :aria-pressed="voiceSettings.mode === m"
            @click="patchVoice({ mode: m })"
          >
            {{ t(`kwami.voice.mode.${m}`) }}
          </button>
        </div>
      </div>

      <label v-if="pick.engine !== 'browser'" class="flex items-center justify-between gap-3 text-xs">
        <span class="flex flex-col">
          <span class="text-default">{{ t('kwami.voice.bargeIn') }}</span>
          <span class="text-[10px] text-dimmed">{{ t('kwami.voice.bargeInDesc') }}</span>
        </span>
        <USwitch size="sm" :model-value="voiceSettings.bargeIn" @update:model-value="(v: boolean) => patchVoice({ bargeIn: v })" />
      </label>

      <div class="flex flex-col gap-1 text-xs">
        <label class="flex items-center justify-between gap-3">
          <span class="flex flex-col">
            <span class="text-default">{{ t('kwami.voice.wake.label') }}</span>
            <span class="text-[10px] text-dimmed">{{ t('kwami.voice.wake.desc') }}</span>
          </span>
          <USwitch
            size="sm"
            :model-value="wake.enabled.value"
            :disabled="!wake.supported"
            @update:model-value="(v: boolean) => wake.setEnabled(v)"
          />
        </label>
        <span v-if="wakeNote" class="text-[10px]" :class="wake.state.value === 'armed' ? 'text-primary' : 'text-warning'">{{ wakeNote }}</span>
      </div>

      <label class="flex items-center justify-between gap-3 text-xs">
        <span class="flex flex-col">
          <span class="text-default">{{ t('kwami.voice.fastPathLabel') }}</span>
          <span class="text-[10px] text-dimmed">{{ t('kwami.voice.fastPathDesc') }}</span>
        </span>
        <USwitch size="sm" :model-value="voiceSettings.fastPath" @update:model-value="(v: boolean) => patchVoice({ fastPath: v })" />
      </label>

      <div class="flex items-center justify-between gap-3 text-xs">
        <span class="text-default">{{ t('kwami.voice.idle.label') }}</span>
        <USelect
          size="xs"
          class="w-40"
          :items="idleItems"
          :model-value="voiceSettings.idleMinutes"
          @update:model-value="(v) => patchVoice({ idleMinutes: Number(v) })"
        />
      </div>
    </div>
  </KwamiSection>
</template>
