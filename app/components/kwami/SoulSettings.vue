<script setup lang="ts">
// Kwami's soul — who the Copilot is when it speaks: kwami.io's Soul panel (presets,
// identity, traits, tone, emotional dials). It shapes SPOKEN turns only (a persona
// addendum + the voice's delivery); the Copilot keeps its tools and rules.
import type { SoulPreset } from 'kwami'
import { BUILTIN_SOULS, SOUL_DIALS, SOUL_LENGTHS, SOUL_LIMITS, SOUL_TONES, soulFromKwamiPreset, type KwamiSoul } from '~/kwami/voice/soul'

const { t } = useI18n({ useScope: 'global' })
const { voiceSettings, setSoul, patchSoul } = useKwamiVoiceSettings()
const soul = computed(() => voiceSettings.value.soul)

// kwami's 20 souls, loaded with the library (already in memory while this tab is open).
const kwamiSouls = shallowRef<SoulPreset[]>([])
onMounted(async () => {
  try {
    const k = await import('kwami')
    kwamiSouls.value = k.soulPresets ?? []
  } catch {
    kwamiSouls.value = []
  }
})

const presetItems = computed(() => [
  ...BUILTIN_SOULS.map((s) => ({ id: s.presetId!, name: s.name, soul: s })),
  ...kwamiSouls.value.map((p) => ({ id: p.id, name: `${p.name} · ${t(`kwami.soul.kwamiPreset`, { id: p.id })}`, soul: soulFromKwamiPreset(p) }))
])

const toneItems = computed(() => SOUL_TONES.map((v) => ({ value: v, label: t(`kwami.soul.tones.${v}`) })))
const lengthItems = computed(() => SOUL_LENGTHS.map((v) => ({ value: v, label: t(`kwami.soul.lengths.${v}`) })))

const traitDraft = ref('')
function addTrait() {
  const v = traitDraft.value.trim().slice(0, SOUL_LIMITS.trait)
  traitDraft.value = ''
  if (!v || soul.value.traits.includes(v) || soul.value.traits.length >= SOUL_LIMITS.traits) return
  patchSoul({ traits: [...soul.value.traits, v] })
}
function removeTrait(tr: string) {
  patchSoul({ traits: soul.value.traits.filter((x) => x !== tr) })
}
function setDial(k: (typeof SOUL_DIALS)[number], v: number) {
  patchSoul({ dials: { ...soul.value.dials, [k]: v } })
}
function pickPreset(s: KwamiSoul) {
  setSoul(s)
}
</script>

<template>
  <KwamiSection id="soul" icon="i-lucide-sparkle" :title="t('kwami.soul.title')" :description="t('kwami.soul.desc')">
    <div class="flex flex-col gap-3">
      <div class="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
        <button
          v-for="p in presetItems"
          :key="p.id"
          type="button"
          class="truncate rounded-md px-2 py-1 text-[11px] ring-1 ring-inset transition-colors"
          :class="soul.presetId === p.id ? 'bg-primary/10 text-highlighted ring-primary/50' : 'bg-elevated/50 text-default ring-default hover:bg-elevated'"
          :aria-pressed="soul.presetId === p.id"
          @click="pickPreset(p.soul)"
        >
          {{ p.name }}
        </button>
      </div>

      <UFormField :label="t('kwami.soul.name')" size="xs">
        <UInput :model-value="soul.name" :maxlength="SOUL_LIMITS.name" size="xs" class="w-full" @update:model-value="(v: string | number) => patchSoul({ name: String(v) })" />
      </UFormField>
      <UFormField :label="t('kwami.soul.personality')" :hint="`${soul.personality.length}/${SOUL_LIMITS.personality}`" size="xs">
        <UTextarea :model-value="soul.personality" :maxlength="SOUL_LIMITS.personality" :rows="2" autoresize size="xs" class="w-full" @update:model-value="(v: string) => patchSoul({ personality: v })" />
      </UFormField>

      <div class="flex flex-col gap-1.5">
        <span class="text-[10px] text-dimmed">{{ t('kwami.soul.traits') }}</span>
        <div class="flex flex-wrap items-center gap-1">
          <UBadge v-for="tr in soul.traits" :key="tr" color="neutral" variant="soft" size="sm" class="gap-1">
            {{ tr }}
            <button type="button" class="opacity-60 hover:opacity-100" :aria-label="t('kwami.soul.removeTrait', { trait: tr })" @click="removeTrait(tr)">
              <UIcon name="i-lucide-x" class="size-3" />
            </button>
          </UBadge>
          <UInput
            v-if="soul.traits.length < SOUL_LIMITS.traits"
            v-model="traitDraft"
            :placeholder="t('kwami.soul.addTrait')"
            :maxlength="SOUL_LIMITS.trait"
            size="xs"
            class="w-28"
            @keydown.enter.prevent="addTrait"
            @blur="addTrait"
          />
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <UFormField :label="t('kwami.soul.tone')" size="xs">
          <USelect :model-value="soul.emotionalTone" :items="toneItems" size="xs" class="w-full" @update:model-value="(v) => patchSoul({ emotionalTone: v as typeof soul.emotionalTone })" />
        </UFormField>
        <UFormField :label="t('kwami.soul.length')" size="xs">
          <USelect :model-value="soul.responseLength" :items="lengthItems" size="xs" class="w-full" @update:model-value="(v) => patchSoul({ responseLength: v as typeof soul.responseLength })" />
        </UFormField>
      </div>

      <KwamiSlider
        v-for="k in SOUL_DIALS"
        :key="k"
        :label="t(`kwami.soul.dials.${k}`)"
        :model-value="soul.dials[k]"
        :limit="{ min: 0, max: 100, step: 1 }"
        @update:model-value="(v: number) => setDial(k, v)"
      />
    </div>
  </KwamiSection>
</template>
