<script setup lang="ts">
// The Copilot Skills tab: a searchable library of reusable prompt templates.
// Clicking one loads its prompt into the composer and switches to Chat (see
// useCopilotSkills' useSkill). Built-ins ship with the app; "+ New" saves a custom
// one to this device (localStorage, same tier as the other panel prefs).
import { SKILL_CATEGORIES, filterSkills, type CopilotSkill, type CopilotSkillCategory } from '~/copilot/copilotSkills'

const { skills, addSkill, deleteSkill, useSkill } = useCopilotSkills()
const { t } = useI18n({ useScope: 'global' })

const query = ref('')
const activeCategory = ref<CopilotSkillCategory | 'all'>('all')

const filtered = computed(() => filterSkills(skills.value, query.value, activeCategory.value))
const hasFilters = computed(() => query.value.trim().length > 0 || activeCategory.value !== 'all')

function clearFilters() {
  query.value = ''
  activeCategory.value = 'all'
}

function categoryLabel(c: CopilotSkillCategory): string {
  return t(`copilot.skills.category.${c}`)
}

function chipClass(active: boolean): string {
  return active
    ? 'border-primary/35 bg-primary/10 text-primary'
    : 'border-default/70 bg-default/50 text-muted hover:bg-elevated'
}

// ── Add-skill inline form ──────────────────────────────────────────────────
const formOpen = ref(false)
const draftTitle = ref('')
const draftDescription = ref('')
const draftPrompt = ref('')
const draftCategory = ref<CopilotSkillCategory>('dashboard')

const categoryItems = computed(() => SKILL_CATEGORIES.map((c) => ({ label: categoryLabel(c.value), value: c.value })))

function openForm() {
  formOpen.value = true
}
function resetForm() {
  draftTitle.value = ''
  draftDescription.value = ''
  draftPrompt.value = ''
  draftCategory.value = 'dashboard'
  formOpen.value = false
}
function saveDraft() {
  if (!draftTitle.value.trim() || !draftPrompt.value.trim()) return
  addSkill({
    title: draftTitle.value,
    description: draftDescription.value,
    prompt: draftPrompt.value,
    category: draftCategory.value
  })
  resetForm()
}

function onCardClick(skill: CopilotSkill) {
  useSkill(skill)
}
</script>

<template>
  <div class="panel-page-split flex h-full flex-col">
    <div class="shrink-0 space-y-2 px-3 py-2">
      <div class="flex items-center gap-1.5">
        <UInput
          v-model="query"
          size="xs"
          icon="i-lucide-search"
          class="min-w-0 flex-1"
          :placeholder="$t('copilot.skills.searchPlaceholder')"
        />
        <UTooltip :text="$t('copilot.skills.new')">
          <UButton
            icon="i-lucide-plus"
            color="neutral"
            :variant="formOpen ? 'soft' : 'subtle'"
            size="xs"
            square
            :aria-label="$t('copilot.skills.new')"
            @click="formOpen ? resetForm() : openForm()"
          />
        </UTooltip>
      </div>

      <div class="flex flex-wrap gap-1">
        <button
          type="button"
          class="rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors"
          :class="chipClass(activeCategory === 'all')"
          @click="activeCategory = 'all'"
        >
          {{ $t('copilot.skills.categoryAll') }}
        </button>
        <button
          v-for="c in SKILL_CATEGORIES"
          :key="c.value"
          type="button"
          class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors"
          :class="chipClass(activeCategory === c.value)"
          @click="activeCategory = activeCategory === c.value ? 'all' : c.value"
        >
          <UIcon :name="c.icon" class="size-3" />
          {{ categoryLabel(c.value) }}
        </button>
      </div>
    </div>

    <!-- New-skill form -->
    <div v-if="formOpen" class="shrink-0 space-y-1.5 border-y border-default bg-elevated/40 px-3 py-2.5">
      <UInput v-model="draftTitle" size="xs" :placeholder="$t('copilot.skills.form.titlePlaceholder')" />
      <UInput v-model="draftDescription" size="xs" :placeholder="$t('copilot.skills.form.descriptionPlaceholder')" />
      <UTextarea
        v-model="draftPrompt"
        :rows="2"
        :maxrows="6"
        autoresize
        size="xs"
        :placeholder="$t('copilot.skills.form.promptPlaceholder')"
      />
      <div class="flex items-center justify-between gap-2">
        <USelect v-model="draftCategory" :items="categoryItems" value-key="value" size="xs" class="min-w-0 flex-1" />
        <div class="flex shrink-0 items-center gap-1">
          <UButton size="xs" color="neutral" variant="ghost" :label="$t('copilot.skills.form.cancel')" @click="resetForm" />
          <UButton
            size="xs"
            color="primary"
            variant="solid"
            :disabled="!draftTitle.trim() || !draftPrompt.trim()"
            :label="$t('copilot.skills.form.save')"
            @click="saveDraft"
          />
        </div>
      </div>
    </div>

    <div class="panel-page-main min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
      <div v-if="!filtered.length" class="flex h-full flex-col items-center justify-center gap-2 px-4 text-center" role="status">
        <UIcon name="i-lucide-search-x" class="size-6 text-dimmed" />
        <p class="text-xs text-muted">{{ $t('copilot.skills.empty') }}</p>
        <button
          v-if="hasFilters"
          type="button"
          class="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary"
          @click="clearFilters"
        >
          {{ $t('copilot.skills.clearFilters') }}
        </button>
      </div>

      <TransitionGroup
        v-else
        tag="div"
        name="skill-card"
        class="grid gap-1.5 pt-2.5"
        style="grid-template-columns: repeat(auto-fill, minmax(132px, 1fr))"
      >
        <div v-for="s in filtered" :key="s.id" class="group/skill relative">
          <button
            type="button"
            class="skill-card flex h-full w-full flex-col items-start gap-1.5 rounded-lg border border-default/70 bg-default/40 p-2.5 text-left transition-colors hover:border-primary/40 hover:bg-elevated"
            @click="onCardClick(s)"
          >
            <div class="flex size-7 items-center justify-center rounded-md bg-primary/10">
              <UIcon :name="s.icon" class="size-3.5 text-primary" />
            </div>
            <span class="line-clamp-1 w-full text-xs font-medium text-highlighted">{{ s.title }}</span>
            <span class="line-clamp-2 w-full text-[10.5px] leading-snug text-dimmed">{{ s.description }}</span>
          </button>
          <UButton
            v-if="!s.builtin"
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            class="absolute right-1 top-1 opacity-0 transition-opacity group-hover/skill:opacity-100"
            :aria-label="$t('copilot.skills.deleteSkill')"
            @click.stop="deleteSkill(s.id)"
          />
        </div>
      </TransitionGroup>
    </div>
  </div>
</template>

<style scoped>
.skill-card-enter-active,
.skill-card-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}
.skill-card-enter-from,
.skill-card-leave-to {
  opacity: 0;
  transform: scale(0.96);
}
.skill-card-leave-active {
  position: absolute;
}

@media (prefers-reduced-motion: reduce) {
  .skill-card-enter-active,
  .skill-card-leave-active {
    transition: none;
  }
}
</style>
