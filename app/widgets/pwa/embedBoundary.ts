export function isEmbeddedWidgetPath(path: string): boolean {
  return path.startsWith('/embed/')
}
interface WorkerRegistration { scope: string; unregister(): Promise<boolean> }

/** An older native WebView may already have installed the full workspace PWA.
 * Retire its root registration without touching caches, journals, or the
 * widget's more-specific offline registration. Browser PWAs keep their worker. */
export async function retireNativeWorkspaceWorker(
  origin: string,
  native: boolean,
  workers?: { getRegistrations(): Promise<readonly WorkerRegistration[]> }
): Promise<void> {
  if (!native || !workers?.getRegistrations) return
  const registrations = await workers.getRegistrations()
  for (const registration of registrations) {
    const scope = new URL(registration.scope)
    if (scope.origin === origin && scope.pathname === '/') await registration.unregister()
  }
}
