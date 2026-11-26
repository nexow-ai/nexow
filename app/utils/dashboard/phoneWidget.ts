// The starter module behind the empty-hero "Add a phone" tile: one call to
// ctx.embed.phone with the id of the phone the server just created. Mirrors
// embedWidget.ts — a tiny fixed module written straight into the widget record, no
// AI turn involved — so the phone rides every system a widget already has
// (groups, wires, reflow, bundles) with nothing new to teach them.
//
// A phone is a BILLED resource bound to one account. Everything that must treat it
// differently (no publishing, a dedicated editor instead of the AI builder, its
// own context-menu items) recognises it through readPhoneWidget, and only code
// this module itself produced round-trips.

export interface PhoneWidgetInput {
  phoneId: string
}

/** The `const phone = {…};` line phoneWidgetCode writes, on its own line. */
const PHONE_PAYLOAD_RE = /^ {2}const phone = (\{.*\});$/m

/**
 * The phone a widget is EXACTLY the "Add a phone" starter for — or null for
 * anything else. A round trip (parse, re-generate, compare), not a pattern match:
 * the answer decides whether the widget gets the phone editor and the phone menu,
 * and a widget that merely mentions ctx.embed.phone somewhere is not one.
 */
export function readPhoneWidget(code: string | null | undefined): PhoneWidgetInput | null {
  if (!code) return null
  const payload = PHONE_PAYLOAD_RE.exec(code)?.[1]
  if (!payload) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { phoneId } = parsed as { phoneId?: unknown }
  if (typeof phoneId !== 'string' || !phoneId) return null
  const input: PhoneWidgetInput = { phoneId }
  return phoneWidgetCode(input) === code ? input : null
}

/** `Phone · United States` — the box title a new phone opens with. */
export function phoneWidgetTitle(countryName: string): string {
  const name = countryName.trim()
  return name ? `Phone · ${name}` : 'Phone'
}

/** The box title of a phone without a number — the Android device alone. */
export const ANDROID_WIDGET_TITLE = 'Android device'

export function phoneWidgetCode(input: PhoneWidgetInput): string {
  const phone = { phoneId: input.phoneId }

  return `export async function render(ctx) {
  const phone = ${JSON.stringify(phone)};
  ctx.mount.innerHTML = '<div style="padding:8px;font:12px var(--nexow-font,system-ui);color:var(--nexow-muted,#a1a1aa)">Loading phone…</div>';
  try {
    await ctx.embed.phone({ id: phone.phoneId, title: 'Phone' });
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    ctx.mount.innerHTML = '<pre style="margin:0;padding:8px;white-space:pre-wrap;color:#f87171;font:12px ui-monospace,monospace"></pre>';
    ctx.mount.querySelector('pre').textContent = message;
  }
}
`
}
