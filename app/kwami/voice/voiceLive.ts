// Whether a Kwami voice session is live — a LEAF the always-mounted chrome (the dock's
// mic, the floating orb's mount point) can read without importing the voice stack.
//
// useKwamiVoice pulls the Copilot, the realtime connection and the speech pipeline;
// the dock renders on first paint for everyone. So the dock and AppWorkspace read this
// flag, and load the voice composable only when someone taps the mic.

import { shallowRef } from 'vue'

/** True while a session is starting or on (useKwamiVoice keeps it in step). */
export const kwamiVoiceLive = shallowRef(false)

/** True while the "Hey Kwami" wake word is listening (useKwamiWakeWord). */
export const kwamiWakeArmed = shallowRef(false)

/** Start or end the voice session, loading the voice stack on first use. */
export async function toggleKwamiVoice(): Promise<void> {
  const { useKwamiVoice } = await import('~/composables/kwami/useKwamiVoice')
  const nuxtApp = useNuxtApp()
  nuxtApp.runWithContext(() => useKwamiVoice().toggle())
}

/** Start a session (the wake word): `firstUtterance` is what was said after the name
 *  ("Hey Kwami, open settings"), handled as soon as the session is ready. */
export async function startKwamiVoice(firstUtterance?: string): Promise<void> {
  const { useKwamiVoice } = await import('~/composables/kwami/useKwamiVoice')
  const nuxtApp = useNuxtApp()
  await nuxtApp.runWithContext(() => useKwamiVoice().start({ firstUtterance }))
}
