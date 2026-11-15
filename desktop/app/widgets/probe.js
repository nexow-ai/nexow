// `nexow-desktop --probe`: checks, from INSIDE a widget, that the desktop host isolates
// widgets the way the web app does. Each line is logged with a PROBE prefix; the app
// prints it under the `widget` log target.
//
//   qt=undefined        the WebChannel is not reachable from widget code
//   parentQt=blocked    nor through the parent window (opaque origin, cross-origin)
//   origin=null         the frame has an opaque origin, like the web sandbox
//   secure=true         a secure context, so crypto.subtle etc. behave as on the web
//   subtle=object
//   store rejected      an unserved request settles (rejects) instead of hanging
export async function render(ctx) {
  let parentQt
  try {
    parentQt = typeof window.parent.qt
  } catch (e) {
    parentQt = 'blocked'
  }
  const report = {
    qt: typeof qt,
    parentQt,
    origin: String(window.location.origin),
    secure: window.isSecureContext,
    subtle: typeof (window.crypto && window.crypto.subtle)
  }
  console.log('PROBE ' + Object.entries(report).map(([k, v]) => `${k}=${v}`).join(' '))
  ctx.mount.style.cssText = 'font:14px/1.5 ui-monospace, monospace;padding:16px;white-space:pre'
  ctx.mount.textContent = JSON.stringify(report, null, 2)
  try {
    await ctx.store.get('probe')
    console.log('PROBE store resolved')
  } catch (e) {
    console.log('PROBE store rejected: ' + (e && e.message))
  }
}
