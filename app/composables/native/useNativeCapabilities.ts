// Reactive view of what THIS browser can do, plus the live permission state for
// the capabilities that expose one.
//
// Detection is a pure function (native/capabilities.ts); this composable is the
// Vue-side cache. It runs once per app load and is shared through useState, so the
// Device tab, the composer mic button and the dashboard wake-lock toggle all read
// the same answer instead of re-probing on every render.
//
// Permission state is deliberately separate from support: `supported.camera` means
// the API exists, `permission('camera') === 'denied'` means the user said no. A
// control should be visible-but-explained in the second case, absent in the first.

import {
  NATIVE_CAPABILITIES,
  detectNativeSupport,
  isIos,
  isStandalonePwa,
  type NativeCapabilityId
} from '~/native/capabilities'

function emptySupport(): Record<NativeCapabilityId, boolean> {
  const out = {} as Record<NativeCapabilityId, boolean>
  for (const cap of NATIVE_CAPABILITIES) out[cap.id] = false
  return out
}

export function useNativeCapabilities() {
  // SSR renders every capability as unsupported, which is the correct answer for
  // a server: it has no device. The client refreshes on mount.
  const supported = useState<Record<NativeCapabilityId, boolean>>('native-support', emptySupport)
  const permissions = useState<Partial<Record<NativeCapabilityId, PermissionState>>>('native-permissions', () => ({}))
  const standalone = useState<boolean>('native-standalone', () => false)
  const ios = useState<boolean>('native-ios', () => false)
  const probed = useState<boolean>('native-probed', () => false)

  /** Re-run detection. Cheap (property reads) — safe to call after an install. */
  function refresh() {
    if (!import.meta.client) return
    supported.value = detectNativeSupport()
    standalone.value = isStandalonePwa()
    ios.value = isIos()
    probed.value = true
  }

  /**
   * Ask the Permissions API for the capabilities that answer to it, and keep
   * listening: a user granting notifications from the URL bar must flip the
   * switch in Settings without a reload.
   */
  async function refreshPermissions() {
    if (!import.meta.client || !navigator.permissions?.query) return
    await Promise.all(NATIVE_CAPABILITIES.map(async (cap) => {
      if (!cap.permission || !supported.value[cap.id]) return
      try {
        // Unknown names throw TypeError — that's a browser that doesn't model this
        // permission, not an error worth surfacing.
        const status = await navigator.permissions.query({ name: cap.permission as PermissionName })
        permissions.value = { ...permissions.value, [cap.id]: status.state }
        status.onchange = () => {
          permissions.value = { ...permissions.value, [cap.id]: status.state }
        }
      } catch {
        /* not modelled here */
      }
    }))
  }

  function isSupported(id: NativeCapabilityId): boolean {
    return supported.value[id] === true
  }

  function permission(id: NativeCapabilityId): PermissionState | 'unknown' {
    return permissions.value[id] ?? 'unknown'
  }

  /** Support minus an explicit denial — what a control should gate itself on. */
  function isUsable(id: NativeCapabilityId): boolean {
    return isSupported(id) && permission(id) !== 'denied'
  }

  /**
   * Why a capability is missing, for the UI to explain rather than just hide.
   * `install` is the interesting one: on iOS, push and badging only exist once
   * the app is on the home screen, so "unsupported" here is a fixable state.
   */
  function unavailableReason(id: NativeCapabilityId): 'none' | 'install' | 'denied' | 'unsupported' {
    if (isSupported(id)) return permission(id) === 'denied' ? 'denied' : 'none'
    if (ios.value && !standalone.value && (id === 'push' || id === 'badge')) return 'install'
    return 'unsupported'
  }

  if (import.meta.client && !probed.value) {
    refresh()
    void refreshPermissions()
  }

  return {
    supported,
    permissions,
    standalone,
    ios,
    probed,
    refresh,
    refreshPermissions,
    isSupported,
    isUsable,
    permission,
    unavailableReason
  }
}
