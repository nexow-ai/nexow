// The Skills tab's data layer: the built-in library plus the user's own saved
// skills (localStorage-backed, device-local — same tier as the other UI prefs in
// useCopilotPanel.ts, not cloud-synced), and the bridge that hands a chosen skill's
// prompt to the Chat tab.
//
// The bridge is a plain module-level ref, not useState: it's read exactly once, by
// CopilotChatTab's onMounted, and the Chat/History/Skills tabs are mutually
// exclusive keyed renders (CopilotPanel.vue's `<Transition :key="copilotTab">`) —
// so the Chat tab always REMOUNTS fresh when a skill sends it here. No SSR
// reactivity or cross-request keying is needed for that.

import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'
import { copilotUid } from '~/copilot/copilotTypes'
import {
  BUILTIN_SKILLS,
  isCopilotSkillList,
  type CopilotSkill,
  type CopilotSkillCategory
} from '~/copilot/copilotSkills'

const MAX_CUSTOM_SKILLS = 100

const pendingSkillPrompt = ref('')

/** Consumed once by CopilotChatTab on mount: returns the prompt to prefill (if a
 *  skill was just picked) and clears it so a later remount doesn't reapply it. */
export function takePendingSkillPrompt(): string {
  const text = pendingSkillPrompt.value
  pendingSkillPrompt.value = ''
  return text
}

export function useCopilotSkills() {
  const customSkills = usePersistedJsonState<CopilotSkill[]>(
    'nexow-copilot-custom-skills',
    () => [],
    isCopilotSkillList
  )
  const { copilotTab } = useCopilotPanel()

  const skills = computed<CopilotSkill[]>(() => [...customSkills.value, ...BUILTIN_SKILLS])

  function addSkill(input: {
    title: string
    description: string
    prompt: string
    category: CopilotSkillCategory
    icon?: string
  }): void {
    const title = input.title.trim()
    const prompt = input.prompt.trim()
    if (!title || !prompt) return
    const skill: CopilotSkill = {
      id: copilotUid(),
      category: input.category,
      icon: input.icon || 'i-lucide-sparkles',
      title,
      description: input.description.trim(),
      prompt,
      builtin: false
    }
    customSkills.value = [skill, ...customSkills.value].slice(0, MAX_CUSTOM_SKILLS)
  }

  function deleteSkill(id: string): void {
    customSkills.value = customSkills.value.filter((s) => s.id !== id)
  }

  /** Load a skill's prompt into the composer and switch to the Chat tab. */
  function useSkill(skill: CopilotSkill): void {
    pendingSkillPrompt.value = skill.prompt
    copilotTab.value = 'chat'
  }

  return { skills, customSkills, addSkill, deleteSkill, useSkill }
}
