// Stub for `virtual:pwa-register/vue` under Vitest.
//
// @vite-pwa/nuxt resolves that id to a pseudo file URL
// (`file:///@vite-plugin-pwa/virtual:pwa-register/vue`). Node's createRequire /
// fileURLToPath rejects it on Windows, so every nuxt-environment suite fails to
// load (#197 §3). Tests never need a real service worker — export the same
// surface the virtual module does.
export function useRegisterSW(_opts?: unknown) {
  return {
    needRefresh: { value: false },
    offlineReady: { value: false },
    updateServiceWorker: async () => {}
  }
}

export default useRegisterSW
