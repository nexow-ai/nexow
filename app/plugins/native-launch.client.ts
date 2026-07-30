// "Open with Nexow": consume files the OS hands the installed app.
//
// The manifest registers Nexow as a handler for .json (nuxt.config
// pwa.manifest.file_handlers). When the user opens one from Finder/Explorer, the
// browser launches the app and delivers the file handles through `launchQueue` —
// which fires ONCE, early, and only if a consumer is set. Missing that window
// means the launch is silently dropped, which is why this runs from a plugin
// rather than a component.
//
// Chromium desktop only. Everywhere else `launchQueue` is undefined and this
// plugin does nothing, which is the correct outcome — the in-app pickers are
// unaffected.
//
// Both file kinds we accept are ours and are re-validated by their real
// importers; the sniffing here only decides WHERE to send it. An unrecognised
// JSON file is reported, never guessed at.

import { parseBundle } from '~/backup'
import { notify } from '~/utils/notify'

interface LaunchParams {
  files?: FileSystemFileHandle[]
  targetURL?: string
}

interface LaunchQueue {
  setConsumer: (consumer: (params: LaunchParams) => void) => void
}

/** Is this text a theme export? The theme importer is tolerant by design (it
 *  repairs fields rather than rejecting), so it can't be used as a detector —
 *  check the shape the exporter writes instead. */
function looksLikeTheme(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return false
    // The three fields an AppearancePrefs export always carries, and that nothing
    // else we read does.
    return parsed.version === 1 && typeof parsed.themes === 'object' && typeof parsed.radius === 'string'
  } catch {
    return false
  }
}

export default defineNuxtPlugin(() => {
  const queue = (window as Window & { launchQueue?: LaunchQueue }).launchQueue
  if (!queue?.setConsumer) return

  const { setLaunchedFile } = useLaunchedFile()
  const { openSettings } = useSettings()
  const { themesOpen } = useThemesPanel()

  queue.setConsumer((params) => {
    const handle = params.files?.[0]
    if (!handle) return

    void (async () => {
      try {
        const file = await handle.getFile()
        const text = await file.text()

        // Backups first: parseBundle is strict (it checks a format marker), so a
        // pass here is conclusive and a throw just means "not a backup".
        try {
          parseBundle(text)
          setLaunchedFile({ name: file.name, text, kind: 'backup' })
          openSettings('general')
          return
        } catch {
          /* not a backup — try the other kind */
        }

        if (looksLikeTheme(text)) {
          setLaunchedFile({ name: file.name, text, kind: 'theme' })
          themesOpen.value = true
          return
        }

        notify({
          level: 'warn',
          title: 'Nexow can’t open that file',
          description: `${file.name} is not a Nexow backup or theme.`,
          source: 'native'
        })
      } catch (e) {
        notify({
          level: 'error',
          title: 'Could not read that file',
          description: e instanceof Error ? e.message : String(e),
          source: 'native'
        })
      }
    })()
  })
})
