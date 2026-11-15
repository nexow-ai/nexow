/** Trusted embed-host API. No user actions or mutations are replayed. */
export interface MobileRuntimePorts {
  probe(): Promise<{ rendered?: boolean; domNodes: number }>
  pause(): void
  resume(): void
  session(token: string | null): void
  flush?(): Promise<void>
}
export interface MobileRuntimeHost {
  __nexowMobileHost?: {
    version: 1
    check(token: string | null): Promise<boolean>
    pause(): void
    flush(): Promise<void>
  }
  document: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>
}
export function installMobileRuntime(host: MobileRuntimeHost, ports: MobileRuntimePorts): () => void {
  let checking: Promise<boolean> | null = null
  let disposed = false
  const api = {
    version: 1 as const,
    pause: () => { if (!disposed) ports.pause() },
    flush: () => disposed ? Promise.reject(new Error('Widget closed')) : ports.flush?.() ?? Promise.resolve(),
    check(token: string | null): Promise<boolean> {
      if (disposed) return Promise.resolve(false)
      ports.session(token)
      if (checking) return checking
      // resumeData is idempotent and reopens existing subscriptions only once.
      ports.resume()
      checking = ports.probe().then((result) => !disposed &&
        (result.rendered ?? result.domNodes > 5)).finally(() => { checking = null })
      return checking
    },
  }
  host.__nexowMobileHost = api
  const visibility = () => {
    if (host.document.hidden) api.pause()
    // Native resumes only after supplying a valid session. Browser hosts can
    // resume with their existing cookie-based session.
  }
  host.document.addEventListener('visibilitychange', visibility)
  return () => {
    disposed = true
    host.document.removeEventListener('visibilitychange', visibility)
    ports.pause()
    if (host.__nexowMobileHost === api) delete host.__nexowMobileHost
  }
}
