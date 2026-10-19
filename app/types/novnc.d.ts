// noVNC ships plain ESM with no bundled type declarations for its core modules. We use
// only the RFB class from core/rfb.js (constructed with a target element, a wss URL and
// credentials), so declare just enough for the one dynamic import in PcEmbed.vue.
declare module '@novnc/novnc' {
  export interface RFBCredentials {
    username?: string
    password?: string
    target?: string
  }
  export default class RFB extends EventTarget {
    constructor(
      target: HTMLElement,
      url: string,
      options?: { credentials?: RFBCredentials; shared?: boolean; wsProtocols?: string[] }
    )
    viewOnly: boolean
    scaleViewport: boolean
    resizeSession: boolean
    clipViewport: boolean
    background: string
    focusOnClick: boolean
    sendCtrlAltDel(): void
    disconnect(): void
    focus(): void
  }
}
