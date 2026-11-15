<script setup lang="ts">
// The built-in template browser shared by Settings → Themes and the profile
// theme picker: a row of shelf chips (All · Minimal · Moody · Soft · Vivid ·
// Premium) over a card grid. "All" folds to the first few cards — the catalogue
// is long and the theme editor sits right under it — and unfolds on demand, or by
// itself when the applied template lives below the fold.
//
// Parents build the items (selection, menus, locks); this only filters and folds.
import { PRESET_COLLECTIONS, PRESET_COLLECTION_ICONS, type PresetCollection } from '~/themes/presets/collections'
import { TIER_LOOKS } from '~/themes/tiers'
import type { ThemeGridItem } from '~/themes/themeCard'

const props = withDefaults(defineProps<{
  items: ThemeGridItem[]
  /** Cards shown by "All" before Show all. */
  fold?: number
}>(), { fold: 8 })

const emit = defineEmits<{
  select: [id: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const { promptUpgrade } = usePremiumUi()

type Shelf = 'all' | PresetCollection
const shelf = ref<Shelf>('all')
const expanded = ref(false)

const shelves = computed(() => [
  { id: 'all' as Shelf, icon: 'i-lucide-layout-grid', count: props.items.length },
  ...PRESET_COLLECTIONS.map(c => ({
    id: c as Shelf,
    icon: PRESET_COLLECTION_ICONS[c],
    count: props.items.filter(i => i.collection === c).length
  }))
].filter(s => s.count > 0))

const filtered = computed(() =>
  shelf.value === 'all' ? props.items : props.items.filter(i => i.collection === shelf.value)
)
const folds = computed(() => shelf.value === 'all' && filtered.value.length > props.fold)
const shown = computed(() =>
  folds.value && !expanded.value ? filtered.value.slice(0, props.fold) : filtered.value
)

// Premium shelf on an account that can't render it: one line of pitch.
const premiumLocked = computed(() =>
  shelf.value === 'premium' && filtered.value.some(i => i.tier?.locks)
)

// Never hide the applied template behind the fold.
onMounted(() => {
  const at = props.items.findIndex(i => i.selected)
  if (at >= props.fold) expanded.value = true
})

const premiumHue = TIER_LOOKS.supporter.accent
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <div class="shelf-row" role="toolbar" :aria-label="t('themes.templates')">
      <button
        v-for="s in shelves"
        :key="s.id"
        type="button"
        class="shelf-chip"
        :class="{ 'shelf-chip--on': shelf === s.id, 'shelf-chip--premium': s.id === 'premium' }"
        :style="s.id === 'premium' ? { '--shelf-hue': premiumHue } : undefined"
        :aria-pressed="shelf === s.id"
        @click="shelf = s.id"
      >
        <UIcon :name="s.icon" class="size-3 shrink-0" />
        <span>{{ t(`themes.collections.${s.id}`) }}</span>
        <span class="shelf-count">{{ s.count }}</span>
      </button>
    </div>

    <div
      v-if="premiumLocked"
      class="premium-hint"
      :style="{ '--shelf-hue': premiumHue }"
    >
      <UIcon name="i-lucide-sparkles" class="size-3.5 shrink-0" />
      <span class="min-w-0 flex-1">{{ t('themes.premiumHint') }}</span>
      <UButton
        :label="t('themes.upgrade')"
        size="xs"
        color="neutral"
        variant="subtle"
        class="shrink-0"
        @click="promptUpgrade()"
      />
    </div>

    <ThemesThemeGrid :items="shown" @select="emit('select', $event)" />

    <button
      v-if="folds"
      type="button"
      class="mx-auto flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted transition hover:bg-elevated/60 hover:text-default"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <UIcon :name="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-3" />
      {{ expanded ? t('themes.showLess') : t('themes.showAll', { n: filtered.length }) }}
    </button>
  </div>
</template>

<style scoped>
.shelf-row {
  display: flex;
  gap: 0.25rem;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 1px;
}
.shelf-row::-webkit-scrollbar {
  display: none;
}
.shelf-chip {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.25rem;
  height: 1.5rem;
  padding: 0 0.5rem;
  border-radius: 999px;
  border: 1px solid var(--ui-border);
  font-size: 11px;
  font-weight: 500;
  color: var(--ui-text-muted);
  transition: background-color 0.15s, color 0.15s, border-color 0.15s;
  cursor: pointer;
}
.shelf-chip:hover {
  color: var(--ui-text);
  background: var(--ui-bg-elevated);
}
.shelf-chip--on,
.shelf-chip--on:hover {
  color: var(--ui-text-inverted);
  background: var(--ui-bg-inverted);
  border-color: var(--ui-bg-inverted);
}
.shelf-chip--premium {
  color: color-mix(in srgb, var(--shelf-hue) 78%, var(--ui-text-highlighted));
  border-color: color-mix(in srgb, var(--shelf-hue) 40%, transparent);
}
.shelf-chip--premium.shelf-chip--on {
  color: #fff;
  background: var(--shelf-hue);
  border-color: var(--shelf-hue);
}
.shelf-chip:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 1px;
}
.shelf-count {
  font-size: 10px;
  opacity: 0.6;
  font-variant-numeric: tabular-nums;
}

.premium-hint {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem;
  border-radius: 0.5rem;
  font-size: 11px;
  line-height: 1.35;
  color: var(--ui-text-muted);
  background: color-mix(in srgb, var(--shelf-hue) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--shelf-hue) 28%, transparent);
}
.premium-hint > :first-child {
  color: var(--shelf-hue);
}
</style>
