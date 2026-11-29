// A minimal starter widget: renders the user's own device camera via the host's
// trusted embed bridge (ctx.embed.camera). Mirrors imageWidget.ts's shape — a tiny
// generated module written straight into a widget record, no AI turn involved
// (see the empty-hero "Share my camera" tile in EmptyHero.vue).
export interface CameraWidgetInput {
  title?: string
  facingMode?: 'user' | 'environment'
}

export function cameraWidgetTitle(): string {
  return 'Camera'
}

/** The `const camera = {…};` line cameraWidgetCode writes, on its own line. */
const CAMERA_PAYLOAD_RE = /^ {2}const camera = (\{.*\});$/m

/** The photo-tile's sister: a widget that is EXACTLY the camera starter. */
export function readCameraWidget(code: string | null | undefined): CameraWidgetInput | null {
  if (!code) return null
  const payload = CAMERA_PAYLOAD_RE.exec(code)?.[1]
  if (!payload) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { title, facingMode } = parsed as { title?: unknown; facingMode?: unknown }
  if (typeof title !== 'string') return null
  if (facingMode != null && facingMode !== 'user' && facingMode !== 'environment') return null
  const input: CameraWidgetInput = {
    title,
    ...(facingMode ? { facingMode } : {})
  }
  return cameraWidgetCode(input) === code ? input : null
}

export function cameraWidgetCode(input: CameraWidgetInput = {}): string {
  const camera = {
    title: (input.title ?? '').trim() || cameraWidgetTitle(),
    ...(input.facingMode ? { facingMode: input.facingMode } : {})
  }

  return `export async function render(ctx) {
  const camera = ${JSON.stringify(camera)};
  ctx.mount.innerHTML = '<div style="padding:8px;font:12px var(--nexow-font,system-ui);color:var(--nexow-muted,#a1a1aa)">Requesting camera…</div>';
  try {
    await ctx.embed.camera(camera);
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    ctx.mount.innerHTML = '<pre style="margin:0;padding:8px;white-space:pre-wrap;color:#f87171;font:12px ui-monospace,monospace"></pre>';
    ctx.mount.querySelector('pre').textContent = message;
  }
}
`
}
