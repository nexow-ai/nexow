// Kwami's fast path: simple spoken commands carried out on the device, at once, with no
// model in the loop ("next screen", "open settings", "dark mode", "close everything").
//
// The phrase table is ~/kwami/voice/voiceIntents (pure, anchored, conservative); this
// module performs a matched intent through the SAME app deps and name resolvers the
// Copilot's app tools use (useCopilotAppDeps, ~/copilot/appActions), so "go to forex"
// lands on the same screen whether the fast path or the Copilot heard it. An intent it
// cannot carry out with certainty (an unknown or ambiguous screen name) returns null and
// the words go to the Copilot instead — which can ask.
//
// What it did is recorded (recordVoiceAction) and reaches the Copilot on its next turn in
// the <app_state> block, so the conversation stays coherent without fake chat messages.

import type { VoiceIntent } from '~/kwami/voice/voiceIntents'
import type { AppSurface } from '~/copilot/appActions'
import { resolveScreen, resolveWorkspace, screenPath } from '~/copilot/appActions'
import type { CopilotAppDeps } from '~/copilot/copilotAppTools'

export interface FastPathOutcome {
  /** What Kwami says (short). */
  say: string
  /** Line for the Copilot's next <app_state> ("opened settings"). */
  record?: string
  /** End the voice session once the line is spoken. */
  hangUp?: boolean
}

export interface FastPathEnv {
  app: () => CopilotAppDeps
  t: (key: string, named?: Record<string, unknown>) => string
  stop: () => void
  setMuted: (muted: boolean) => void
  /** Local layout undo; false when there is nothing to undo here. */
  undo: () => boolean
}

const SURFACE_LABEL_KEYS: Record<AppSurface, string> = {
  copilot: 'header.copilot',
  kwami: 'kwami.voice.surfaces.kwami',
  account: 'header.account',
  community: 'header.community',
  marketplace: 'header.marketplace',
  library: 'header.library',
  connectors: 'header.connectors',
  settings: 'header.settings',
  notifications: 'kwami.voice.surfaces.notifications',
  messages: 'kwami.voice.surfaces.messages'
}

/** Carry out an intent. Null = not certain enough; send the words to the Copilot. */
export async function runFastPath(intent: VoiceIntent, env: FastPathEnv): Promise<FastPathOutcome | null> {
  const { t } = env
  const label = (s: AppSurface) => t(SURFACE_LABEL_KEYS[s])
  switch (intent.kind) {
    case 'stop':
      env.stop()
      return { say: '' }
    case 'mute':
      env.setMuted(true)
      return { say: '', record: 'muted the microphone' }
    case 'unmute':
      env.setMuted(false)
      return { say: t('kwami.voice.fast.listening') }
    case 'goodbye':
      return { say: t('kwami.voice.fast.bye'), hangUp: true }
    case 'screen': {
      const app = env.app()
      const r = resolveScreen({ screen: intent.ref }, app.tree())
      if (!r.ok) return null
      await app.goToScreen(r.value.workspace.id, r.value.screen.id)
      return { say: r.value.screen.name, record: `went to the screen ${screenPath(r.value)}` }
    }
    case 'workspace': {
      const app = env.app()
      const tree = app.tree()
      const r = resolveWorkspace(intent.ref, tree)
      if (!r.ok) return null
      const s = resolveScreen({ screen: '', workspace: r.value.id }, tree)
      if (!s.ok) return null
      await app.goToScreen(r.value.id, s.value.screen.id)
      return { say: r.value.name, record: `went to the workspace ${r.value.name}` }
    }
    case 'open': {
      const app = env.app()
      if (intent.surface === 'kwami') await app.openSurface('copilot', { tab: 'kwami' })
      else await app.openSurface(intent.surface, {})
      return { say: label(intent.surface), record: `opened ${intent.surface}` }
    }
    case 'close': {
      env.app().closeSurface(intent.surface === 'kwami' ? 'copilot' : intent.surface)
      return {
        say: intent.surface === 'all' ? t('kwami.voice.fast.closedAll') : t('kwami.voice.fast.closed', { name: label(intent.surface) }),
        record: intent.surface === 'all' ? 'closed every panel' : `closed ${intent.surface}`
      }
    }
    case 'undo':
      // A change the Copilot made is undone by the Copilot (revert_last_change) — the
      // local undo stack doesn't hold changes adopted from a server run.
      if (!env.undo()) return null
      return { say: t('kwami.voice.fast.undone'), record: 'undid the last change' }
    case 'tidy': {
      // Re-composes the active screen (one undo step). A locked screen, or one with
      // nothing to move, goes to the Copilot, which can explain or ask.
      const app = env.app()
      const tree = app.tree()
      const screen = tree.workspaces.find((w) => w.id === tree.activeWorkspaceId)?.screens.find((s) => s.id === tree.activeScreenId)
      if (!screen || screen.locked || !(screen.widgets?.length)) return null
      const res = app.screen.tidy(screen.id)
      if (!res.moved) return null
      return { say: t('kwami.voice.fast.tidied'), record: `tidied the screen ${screen.name}` }
    }
    case 'zoom': {
      // The view, not the layout: no undo step. A phone layout (no zoom) or a screen
      // that isn't mounted goes to the Copilot, which can explain.
      const app = env.app()
      const tree = app.tree()
      const id = tree.activeScreenId
      if (!id) return null
      if (intent.to === 'fit') {
        if (!app.elements.focus?.()) return null
        return { say: t('kwami.voice.fast.zoomFit'), record: 'zoomed the board to fit' }
      }
      const screen = tree.workspaces.find((w) => w.id === tree.activeWorkspaceId)?.screens.find((s) => s.id === id)
      const cur = screen?.zoom ?? 1
      const next = app.screen.setZoom(id, intent.to === 'in' ? cur * 1.25 : cur / 1.25)
      return { say: t(intent.to === 'in' ? 'kwami.voice.fast.zoomIn' : 'kwami.voice.fast.zoomOut'), record: `zoomed the board to ${Math.round(next * 100)}%` }
    }
    case 'mode': {
      await env.app().applySettings({ mode: intent.mode })
      return { say: intent.mode === 'dark' ? t('kwami.voice.fast.dark') : t('kwami.voice.fast.light'), record: `switched to ${intent.mode} mode` }
    }
  }
  return null
}
