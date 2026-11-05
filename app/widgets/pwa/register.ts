import { widgetAppPath } from './contract'

/** Await THIS registration, not navigator.serviceWorker.ready (which can be the dashboard worker). */
export async function registerWidgetApp(id: string): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  const path = widgetAppPath(id)
  const registration = await navigator.serviceWorker.register(`${path}sw.js`, { scope: path })
  if (registration.active) return
  const worker = registration.installing ?? registration.waiting
  if (!worker) throw new Error('Unable to prepare the app')
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => { cleanup(); reject(new Error('App preparation timed out')) }, 15000)
    const changed = () => {
      if (worker.state === 'activated') { cleanup(); resolve() }
      else if (worker.state === 'redundant') { cleanup(); reject(new Error('App preparation failed')) }
    }
    const cleanup = () => { clearTimeout(timeout); worker.removeEventListener('statechange', changed) }
    worker.addEventListener('statechange', changed)
    changed()
  })
}
