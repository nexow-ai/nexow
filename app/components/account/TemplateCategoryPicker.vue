<script setup lang="ts">
// The big category grid: every built-in example, filed by what it is for
// (app/onboarding/templateCategories.ts), one tappable card per category. v-model is
// the picked category ids.
//
// Used twice: inside the onboarding setup (the "what are you into?" step) and inside
// TemplateCategoriesModal (Settings → General → Browse examples). Neither host knows
// what a card looks like; both just read the picks.
//
// Each card shows real covers of the widgets it would install — fanned like a hand of
// cards, so a category reads as "these things" rather than as a word — plus their
// names. The covers are lazy <img>s: a phone that never scrolls to Puzzles never
// downloads them.

import { CATEGORY_GROUPS, TEMPLATE_CATEGORIES, type TemplateCategory } from '~/onboarding/templateCategories'
import { starterCatalog } from '~/onboarding/starterPackFiles'

const model = defineModel<string[]>({ required: true })

const { t } = useI18n({ useScope: 'global' })

const catalog = starterCatalog()

/** How many covers fan out on a card. More reads as clutter at card size. */
const FAN = 3

const sections = computed(() =>
  CATEGORY_GROUPS.map((group) => ({
    group,
    categories: TEMPLATE_CATEGORIES.filter((c) => c.group === group)
  }))
)

/** A card's covers (the first examples that have one) and every example's name. */
function preview(category: TemplateCategory) {
  const entries = category.slugs.map((slug) => ({ slug, ...(catalog.get(slug) ?? { title: slug }) }))
  return {
    covers: entries.filter((e) => e.cover).slice(0, FAN),
    titles: entries.map((e) => e.title)
  }
}
const previews = new Map(TEMPLATE_CATEGORIES.map((c) => [c.id, preview(c)]))

/** Where cover `i` of `n` sits in the fan: -1…1 around the middle, and the middle
 *  one on top so the lead example is the one fully in view. */
function fanStyle(i: number, n: number) {
  const offset = i - (n - 1) / 2
  return { '--i': offset, zIndex: 10 - Math.abs(offset) * 2 }
}

/** The names line under the blurb: the first few, then "+N". */
function namesLine(id: string): string {
  const titles = previews.get(id)?.titles ?? []
  const shown = titles.slice(0, 3).join(' · ')
  return titles.length > 3 ? `${shown} ${t('account.templateCategories.more', { n: titles.length - 3 })}` : shown
}

const picked = computed(() => new Set(model.value))

function toggle(id: string) {
  const next = new Set(model.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  model.value = TEMPLATE_CATEGORIES.filter((c) => next.has(c.id)).map((c) => c.id)
}

const allPicked = computed(() => model.value.length === TEMPLATE_CATEGORIES.length)

function toggleAll() {
  model.value = allPicked.value ? [] : TEMPLATE_CATEGORIES.map((c) => c.id)
}
</script>

<template>
  <div class="tcp">
    <div class="tcp-tools">
      <UButton
        color="neutral"
        variant="soft"
        size="xs"
        class="rounded-lg"
        :icon="allPicked ? 'i-lucide-square-dashed' : 'i-lucide-check-check'"
        @click="toggleAll"
      >
        {{ allPicked ? t('account.templateCategories.clear') : t('account.templateCategories.selectAll') }}
      </UButton>
    </div>

    <section v-for="section in sections" :key="section.group" class="tcp-section">
      <h4 class="tcp-group">{{ t(`account.templateCategories.groups.${section.group}`) }}</h4>

      <div class="tcp-grid">
        <button
          v-for="category in section.categories"
          :key="category.id"
          type="button"
          class="tcp-card"
          :class="{ 'is-on': picked.has(category.id) }"
          :style="{ '--h': category.hue }"
          :aria-pressed="picked.has(category.id)"
          :data-category="category.id"
          @click="toggle(category.id)"
        >
          <span class="tcp-fan" aria-hidden="true">
            <span
              v-for="(cover, i) in previews.get(category.id)!.covers"
              :key="cover.slug"
              class="tcp-cover"
              :style="fanStyle(i, previews.get(category.id)!.covers.length)"
            >
              <img :src="cover.cover" alt="" loading="lazy" decoding="async">
            </span>
            <span v-if="!previews.get(category.id)!.covers.length" class="tcp-cover tcp-cover--icon">
              <UIcon :name="category.icon" class="size-8" />
            </span>
          </span>

          <!-- On the art, not beside the name: the name gets the whole row. -->
          <span class="tcp-count">{{ t('account.templateCategories.count', { n: category.slugs.length }, category.slugs.length) }}</span>

          <span class="tcp-check" aria-hidden="true">
            <UIcon name="i-lucide-check" class="size-3.5" />
          </span>

          <span class="tcp-body">
            <span class="tcp-head">
              <span class="tcp-icon" aria-hidden="true"><UIcon :name="category.icon" class="size-3.5" /></span>
              <span class="tcp-name">{{ t(`account.templateCategories.${category.id}.name`) }}</span>
            </span>
            <span class="tcp-blurb">{{ t(`account.templateCategories.${category.id}.blurb`) }}</span>
            <span class="tcp-names">{{ namesLine(category.id) }}</span>
          </span>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.tcp {
  --a: var(--ui-primary);

  display: flex;
  flex-direction: column;
  gap: 18px;
}

.tcp-tools {
  display: flex;
  justify-content: flex-end;
  margin-bottom: -10px;
}

.tcp-group {
  margin-bottom: 8px;
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ui-text-dimmed);
}

.tcp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr));
  gap: 10px;
}

.tcp-card {
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: 16px;
  background: var(--ui-bg-elevated);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease,
    transform 0.18s ease;
}
.tcp-card:hover {
  border-color: color-mix(in oklch, var(--h) 55%, var(--ui-border));
  transform: translateY(-2px);
}
.tcp-card:focus-visible {
  outline: 2px solid var(--h);
  outline-offset: 2px;
}
.tcp-card.is-on {
  border-color: var(--h);
  box-shadow:
    0 0 0 1px var(--h),
    0 14px 34px -22px var(--h);
}

/* ── the fan of covers ─────────────────────────────────────────────────── */
.tcp-fan {
  position: relative;
  display: block;
  height: 112px;
  overflow: hidden;
  background:
    radial-gradient(120% 90% at 50% 120%, color-mix(in oklch, var(--h) 34%, transparent), transparent 70%),
    color-mix(in oklch, var(--h) 9%, var(--ui-bg-elevated));
}

.tcp-cover {
  --i: 0;

  position: absolute;
  bottom: -26px;
  left: 50%;
  width: 92px;
  height: 92px;
  overflow: hidden;
  border: 1px solid rgb(0 0 0 / 10%);
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 8px 20px -10px rgb(0 0 0 / 45%);
  transform: translateX(calc(-50% + var(--i) * 58px)) rotate(calc(var(--i) * 9deg));
  transform-origin: 50% 120%;
  transition: transform 0.25s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.tcp-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.tcp-card:hover .tcp-cover {
  transform: translateX(calc(-50% + var(--i) * 66px)) translateY(-6px) rotate(calc(var(--i) * 12deg));
}
.tcp-cover--icon {
  display: grid;
  place-items: center;
  background: color-mix(in oklch, var(--h) 18%, var(--ui-bg));
  color: var(--h);
}

.tcp-check {
  position: absolute;
  top: 9px;
  right: 9px;
  z-index: 20;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border: 1.5px solid color-mix(in oklch, var(--ui-text) 30%, transparent);
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-bg) 80%, transparent);
  color: transparent;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease,
    transform 0.2s cubic-bezier(0.3, 1.6, 0.5, 1);
}
.tcp-card.is-on .tcp-check {
  border-color: var(--h);
  background: var(--h);
  color: #fff;
  transform: scale(1.08);
}

/* ── text ──────────────────────────────────────────────────────────────── */
.tcp-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px 12px;
}

.tcp-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.tcp-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: color-mix(in oklch, var(--h) 16%, transparent);
  color: var(--h);
}

.tcp-name {
  min-width: 0;
  overflow: hidden;
  font-size: 0.86rem;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--ui-text-highlighted);
}

.tcp-count {
  position: absolute;
  top: 9px;
  left: 9px;
  z-index: 20;
  padding: 2px 8px;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-bg) 82%, transparent);
  backdrop-filter: blur(6px);
  font-size: 0.66rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-muted);
}

.tcp-blurb {
  font-size: 0.74rem;
  line-height: 1.4;
  color: var(--ui-text-muted);
  text-wrap: pretty;
}

.tcp-names {
  overflow: hidden;
  font-size: 0.68rem;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--ui-text-dimmed);
}

@media (max-width: 640px) {
  .tcp-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .tcp-fan { height: 84px; }
  .tcp-cover {
    width: 70px;
    height: 70px;
    transform: translateX(calc(-50% + var(--i) * 40px)) rotate(calc(var(--i) * 9deg));
  }
  .tcp-blurb,
  .tcp-names { display: none; }
  /* Two columns leave no room for "Prediction markets" on one line, and the name is
     all a phone card says — wrap it rather than cut it. */
  .tcp-name {
    display: -webkit-box;
    overflow: hidden;
    font-size: 0.8rem;
    line-height: 1.2;
    white-space: normal;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tcp-card,
  .tcp-cover,
  .tcp-check { transition: none; }
  .tcp-card:hover { transform: none; }
}
</style>
