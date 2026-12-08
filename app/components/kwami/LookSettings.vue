<script setup lang="ts">
// The settings of a non-blob avatar — black hole, eye, particle face, Jarvis — rendered
// from its field table (~/kwami/looks): one KwamiSection per field section, the right
// control per field kind. Presets (kwami's own, mapped onto the look) and a dice on top.
import { LOOK_FIELDS, EYE_PALETTE_SWATCH, JARVIS_PALETTE_COLORS, ELEVEN_PALETTE_COLORS, randomLook, withChoice, type Look, type LookField, type LookRendererId } from '~/kwami/looks'

export interface LookPreset {
  id: string
  name: string
  look: Look
}

const props = defineProps<{
  renderer: LookRendererId
  look: Look
  presets: readonly LookPreset[]
}>()
const emit = defineEmits<{ set: [Look] }>()
const { t, te } = useI18n({ useScope: 'global' })

const SECTION_ICONS: Record<string, string> = {
  colors: 'i-lucide-palette',
  core: 'i-lucide-circle-dot',
  disk: 'i-lucide-disc',
  effects: 'i-lucide-sparkles',
  motion: 'i-lucide-wind',
  audio: 'i-lucide-audio-lines',
  size: 'i-lucide-scaling',
  geometry: 'i-lucide-circle',
  detail: 'i-lucide-scan',
  follow: 'i-lucide-locate',
  appearance: 'i-lucide-paintbrush',
  speaking: 'i-lucide-message-circle',
  ambient: 'i-lucide-orbit',
  behaviour: 'i-lucide-activity',
  interface: 'i-lucide-layout-dashboard'
}

const sections = computed(() => {
  const out: { id: string, fields: LookField[] }[] = []
  for (const f of LOOK_FIELDS[props.renderer]) {
    if (f.section === 'pose') continue
    let s = out.find((x) => x.id === f.section)
    if (!s) out.push((s = { id: f.section, fields: [] }))
    s.fields.push(f)
  }
  return out
})

const fieldLabel = (f: LookField) => (te(`kwami.looks.fields.${f.key}`) ? t(`kwami.looks.fields.${f.key}`) : f.key)
const optionLabel = (v: string) => (te(`kwami.looks.options.${v}`) ? t(`kwami.looks.options.${v}`) : v)

function set(key: string, value: string | number | boolean) {
  const f = LOOK_FIELDS[props.renderer].find((x) => x.key === key)
  if (f?.kind === 'choice' && f.section === 'colors') emit('set', withChoice(props.renderer, props.look, key, value as string))
  else emit('set', { ...props.look, [key]: value })
}

function limit(f: LookField) {
  if (f.degrees) return { min: Math.round(((f.min ?? 0) * 180) / Math.PI), max: Math.round(((f.max ?? 1) * 180) / Math.PI), step: 1 }
  return { min: f.min ?? 0, max: f.max ?? 1, step: f.step ?? 0.01 }
}

const shown = (f: LookField, v: unknown) => (f.degrees ? Math.round(((v as number) * 180) / Math.PI) : (v as number))
const stored = (f: LookField, v: number) => (f.degrees ? (v * Math.PI) / 180 : v)

/** A palette chip's swatch (eye palettes and Jarvis palettes have known colors). */
function choiceSwatch(f: LookField, v: string): string | null {
  if (props.renderer === 'eye-iris' && f.key === 'palettePreset') {
    const c = EYE_PALETTE_SWATCH[v as keyof typeof EYE_PALETTE_SWATCH]
    return c ? `linear-gradient(135deg, ${c.join(', ')})` : null
  }
  if (props.renderer === 'jarvis' && f.key === 'palettePreset') {
    const c = JARVIS_PALETTE_COLORS[v as keyof typeof JARVIS_PALETTE_COLORS]
    return c ? `linear-gradient(135deg, ${c.secondary}, ${c.primary}, ${c.accent})` : null
  }
  if (props.renderer === 'eleven' && f.key === 'palettePreset') {
    const c = ELEVEN_PALETTE_COLORS[v as keyof typeof ELEVEN_PALETTE_COLORS]
    return c ? `radial-gradient(circle at 35% 30%, ${c.lighter}, ${c.darker})` : null
  }
  return null
}

const activePreset = computed(() => {
  const now = JSON.stringify(props.look)
  return props.presets.find((p) => JSON.stringify(p.look) === now)?.id ?? null
})
</script>

<template>
  <div>
    <KwamiSection
      v-if="presets.length"
      :id="`${renderer}-presets`"
      icon="i-lucide-wand-sparkles"
      :title="t('kwami.presets')"
      :description="t('kwami.presetsDesc')"
      default-open
    >
      <template #actions>
        <UButton
          icon="i-lucide-dices"
          color="neutral"
          variant="outline"
          size="3xs"
          square
          :aria-label="t('kwami.randomize')"
          :title="t('kwami.randomize')"
          @click="emit('set', randomLook(renderer, look))"
        />
      </template>
      <div class="grid grid-cols-2 gap-1.5 @[22rem]:grid-cols-3">
        <button
          v-for="p in presets"
          :key="p.id"
          type="button"
          class="truncate rounded-md px-2 py-1.5 text-left text-xs ring-1 ring-inset transition-colors"
          :class="activePreset === p.id ? 'bg-primary/10 text-highlighted ring-primary/50' : 'bg-elevated/50 text-default ring-default hover:bg-elevated'"
          :aria-pressed="activePreset === p.id"
          @click="emit('set', p.look)"
        >
          {{ p.name }}
        </button>
      </div>
    </KwamiSection>

    <KwamiSection
      v-for="sec in sections"
      :id="`${renderer}-${sec.id}`"
      :key="sec.id"
      :icon="SECTION_ICONS[sec.id] ?? 'i-lucide-sliders-horizontal'"
      :title="t(`kwami.looks.sections.${sec.id}`)"
      :default-open="sec.id === 'colors'"
    >
      <template v-if="!presets.length && sec.id === sections[0]?.id" #actions>
        <UButton
          icon="i-lucide-dices"
          color="neutral"
          variant="outline"
          size="3xs"
          square
          :aria-label="t('kwami.randomize')"
          :title="t('kwami.randomize')"
          @click="emit('set', randomLook(renderer, look))"
        />
      </template>
      <div class="flex flex-col gap-3">
        <template v-for="f in sec.fields" :key="f.key">
          <KwamiSlider
            v-if="f.kind === 'number'"
            :label="fieldLabel(f)"
            :model-value="shown(f, look[f.key])"
            :limit="limit(f)"
            :unit="f.degrees ? '°' : undefined"
            @update:model-value="(v: number) => set(f.key, stored(f, v))"
          />
          <label v-else-if="f.kind === 'boolean'" class="flex items-center justify-between gap-3 text-xs">
            <span class="text-default">{{ fieldLabel(f) }}</span>
            <USwitch size="sm" :model-value="look[f.key] as boolean" @update:model-value="(v: boolean) => set(f.key, v)" />
          </label>
          <div v-else-if="f.kind === 'color'" class="flex items-center gap-2">
            <ThemesColorPopover
              :model-value="look[f.key] as string"
              swatch-class="size-6 rounded-md shadow"
              @update:model-value="(v: string | null) => v && set(f.key, v)"
            />
            <span class="text-xs text-default">{{ fieldLabel(f) }}</span>
            <span class="ml-auto font-mono text-[10px] uppercase text-dimmed">{{ look[f.key] }}</span>
          </div>
          <div v-else-if="f.kind === 'choice'" class="flex flex-col gap-1.5">
            <span class="text-[10px] text-dimmed">{{ fieldLabel(f) }}</span>
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="opt in f.options"
                :key="opt"
                type="button"
                class="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] ring-1 ring-inset transition-colors"
                :class="look[f.key] === opt ? 'bg-primary/10 text-highlighted ring-primary/50' : 'bg-elevated/50 text-default ring-default hover:bg-elevated'"
                :aria-pressed="look[f.key] === opt"
                @click="set(f.key, opt)"
              >
                <span v-if="choiceSwatch(f, opt)" class="size-3 rounded-full ring-1 ring-black/20" :style="{ background: choiceSwatch(f, opt)! }" />
                {{ optionLabel(opt) }}
              </button>
            </div>
          </div>
          <UFormField v-else-if="f.kind === 'text'" :label="fieldLabel(f)" size="xs">
            <UInput
              :model-value="look[f.key] as string"
              :maxlength="f.maxLength"
              size="xs"
              class="w-full"
              @update:model-value="(v: string | number) => set(f.key, String(v))"
            />
          </UFormField>
        </template>
      </div>
    </KwamiSection>
  </div>
</template>
