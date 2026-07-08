import { initAiProviderPrompt } from '~/composables/codegen/useAiProviderPrompt'

export default defineNuxtPlugin(() => {
  initAiProviderPrompt()
})
