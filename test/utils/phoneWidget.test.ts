// @vitest-environment node
//
// The Phone starter module (utils/dashboard/phoneWidget): the round-trip detector
// is what decides whether a widget gets the phone editor, the phone menu and the
// "never publish" rule, so it must recognise exactly its own output and nothing
// that merely looks like it.

import { describe, it, expect } from 'vitest'
import { phoneWidgetCode, phoneWidgetTitle, readPhoneWidget } from '~/utils/dashboard/phoneWidget'
import { widgetPublishKind, isCodeWidget } from '~/utils/dashboard/widgetPublishKind'
import { embedUrlFromCode } from '~/utils/dashboard/embedTarget'

const ID = '11111111-1111-4111-8111-111111111111'

describe('phoneWidgetCode / readPhoneWidget', () => {
  it('round-trips its own output', () => {
    const code = phoneWidgetCode({ phoneId: ID })
    expect(code).toContain('ctx.embed.phone(')
    expect(readPhoneWidget(code)).toEqual({ phoneId: ID })
  })

  it('rejects edited code, a foreign payload line, and nothing at all', () => {
    const code = phoneWidgetCode({ phoneId: ID })
    expect(readPhoneWidget(code.replace('Loading phone…', 'Loading…'))).toBeNull()
    expect(readPhoneWidget(`export async function render(ctx) {\n  const phone = {"phoneId":"${ID}"};\n  ctx.embed.phone({ id: phone.phoneId })\n}\n`)).toBeNull()
    expect(readPhoneWidget('  const phone = {"nope":1};')).toBeNull()
    expect(readPhoneWidget('')).toBeNull()
    expect(readPhoneWidget(null)).toBeNull()
  })

  it('is a phone for publishing purposes, never a code widget and never a site', () => {
    const code = phoneWidgetCode({ phoneId: ID })
    expect(widgetPublishKind(code)).toBe('phone')
    expect(isCodeWidget(code)).toBe(false)
    // No site icon: the embed call is not a web/media one.
    expect(embedUrlFromCode(code)).toBeNull()
  })

  it('titles the box after the country', () => {
    expect(phoneWidgetTitle('United States')).toBe('Phone · United States')
    expect(phoneWidgetTitle('  ')).toBe('Phone')
  })
})
