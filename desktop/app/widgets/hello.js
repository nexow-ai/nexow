// The bundled widget the skeleton boots by default: a real widget module, rendered by
// the real sandbox runtime, exactly as the web app would run it.
export async function render(ctx) {
  const { colors } = ctx.theme
  const el = ctx.mount
  el.style.cssText = [
    'display:grid',
    'place-items:center',
    'height:100%',
    'margin:0',
    'font:600 20px/1.4 system-ui, sans-serif',
    `background:${colors.background}`,
    `color:${colors.text}`
  ].join(';')
  el.innerHTML = `<div style="text-align:center">
    <div>Hello from a Nexow widget</div>
    <div style="font-weight:400;font-size:14px;color:${colors.accent}">hosted by the native desktop app</div>
  </div>`
  console.log('hello widget rendered')
}
