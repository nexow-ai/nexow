import workspacePwa from '@vite-pwa/nuxt/dist/runtime/plugins/pwa.client.js'
import { isEmbeddedWidgetPath, retireNativeWorkspaceWorker } from '~/widgets/pwa/embedBoundary'

export default defineNuxtPlugin({
  name: 'vite-pwa:nuxt:client:plugin',
  enforce: 'post',
  parallel: true,
  setup(app) {
    if (isEmbeddedWidgetPath(window.location.pathname)) {
      const native = typeof window.nexowPersistence?.postMessage === 'function'
      void retireNativeWorkspaceWorker(window.location.origin, native, navigator.serviceWorker).catch(() => {})
      return
    }
    return workspacePwa(app)
  }
})
