// A starter widget whose whole body is one ctx.embed.pc({ vmId }) call — the PC widget.
// The host renders the live VM desktop over it (PcEmbed.vue). Mirrors cameraWidget.ts: a
// tiny generated module written straight into a widget record, no AI turn. The vmId is the
// stable key tying this widget to its virtual_machines row; it survives a Library
// archive/restore round-trip and is unique per copy, so the Library never dedups two PCs
// into one (identical-code dedup can't collapse different vmIds).

import type { VmOs } from '~/widgets/vm/types'

export interface PcWidgetInput {
  vmId: string
  os?: VmOs
  title?: string
}

export function pcWidgetTitle(os?: VmOs): string {
  if (os === 'windows') return 'Windows PC'
  if (os === 'kali') return 'Kali PC'
  if (os === 'ubuntu') return 'Ubuntu PC'
  return 'PC'
}

/** The `const pc = {…};` line pcWidgetCode writes, on its own line. */
const PC_PAYLOAD_RE = /^ {2}const pc = (\{.*\});$/m

/** Parse a widget's code back to its PcWidgetInput, or null if it isn't exactly the PC
 *  starter (regenerating from the parsed value must reproduce the code byte-for-byte). */
export function readPcWidget(code: string | null | undefined): PcWidgetInput | null {
  if (!code) return null
  const payload = PC_PAYLOAD_RE.exec(code)?.[1]
  if (!payload) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { vmId, os, title } = parsed as { vmId?: unknown; os?: unknown; title?: unknown }
  if (typeof vmId !== 'string' || !vmId) return null
  if (os != null && os !== 'windows' && os !== 'ubuntu' && os !== 'kali') return null
  if (title != null && typeof title !== 'string') return null
  const input: PcWidgetInput = {
    vmId,
    ...(os ? { os: os as VmOs } : {}),
    ...(typeof title === 'string' ? { title } : {})
  }
  return pcWidgetCode(input) === code ? input : null
}

export function pcWidgetCode(input: PcWidgetInput): string {
  const pc = {
    vmId: input.vmId,
    ...(input.os ? { os: input.os } : {}),
    title: (input.title ?? '').trim() || pcWidgetTitle(input.os)
  }

  return `export async function render(ctx) {
  const pc = ${JSON.stringify(pc)};
  ctx.mount.innerHTML = '<div style="padding:8px;font:12px var(--nexow-font,system-ui);color:var(--nexow-muted,#a1a1aa)">Connecting to your PC…</div>';
  try {
    await ctx.embed.pc(pc);
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    ctx.mount.innerHTML = '<pre style="margin:0;padding:8px;white-space:pre-wrap;color:#f87171;font:12px ui-monospace,monospace"></pre>';
    ctx.mount.querySelector('pre').textContent = message;
  }
}
`
}
