// What a widget IS, from its code: only 'code' gets the builder footer (WidgetBox). Every
// starter the empty widget offers must be recognised EXACTLY — and a generated widget that
// happens to look like one (a <video>, an <img>) must stay code.
import { describe, expect, it } from 'vitest'
import { cameraWidgetCode } from '~/utils/dashboard/cameraWidget'
import { embedWidgetCode } from '~/utils/dashboard/embedWidget'
import { imageWidgetCode } from '~/utils/dashboard/imageWidget'
import { mediaWidgetCode, readMediaWidget, type MediaWidgetKind } from '~/utils/dashboard/mediaWidget'
import { pcWidgetCode } from '~/utils/dashboard/pcWidget'
import { phoneWidgetCode } from '~/utils/dashboard/phoneWidget'
import { widgetContentKind } from '~/utils/dashboard/widgetContentKind'

describe('widgetContentKind', () => {
  it('a program is code', () => {
    expect(widgetContentKind('export async function render(ctx) { ctx.mount.textContent = "hi" }')).toBe('code')
  })

  it('no code yet is empty', () => {
    expect(widgetContentKind('')).toBe('empty')
    expect(widgetContentKind('   ')).toBe('empty')
    expect(widgetContentKind(null)).toBe('empty')
  })

  it('recognises every starter', () => {
    expect(widgetContentKind(embedWidgetCode({ url: 'https://example.com/' }))).toBe('website')
    expect(widgetContentKind(embedWidgetCode({ url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE' }))).toBe('media')
    expect(widgetContentKind(imageWidgetCode({ url: 'https://cdn.example.com/a.png', title: 'a.png' }))).toBe('image')
    expect(widgetContentKind(cameraWidgetCode())).toBe('camera')
    expect(widgetContentKind(phoneWidgetCode({ phoneId: 'ph-1' }))).toBe('phone')
    expect(widgetContentKind(pcWidgetCode({ vmId: 'vm-1', os: 'ubuntu' }))).toBe('pc')
  })

  it.each(['video', 'audio', 'pdf', 'word', 'excel'] as MediaWidgetKind[])('an uploaded %s is a file', (kind) => {
    expect(widgetContentKind(mediaWidgetCode({ url: `https://cdn.example.com/f.${kind}`, title: `f.${kind}`, kind }))).toBe('file')
  })

  it('a starter someone edited is code again', () => {
    const edited = mediaWidgetCode({ url: 'https://cdn.example.com/a.mp4', title: 'a', kind: 'video' }).replace('controls = true', 'controls = false')
    expect(widgetContentKind(edited)).toBe('code')
    const image = imageWidgetCode({ url: 'https://cdn.example.com/a.png', title: 'a' }) + '\n// mine now'
    expect(widgetContentKind(image)).toBe('code')
  })
})

describe('readMediaWidget', () => {
  it('reads back exactly what mediaWidgetCode wrote', () => {
    const input = { url: 'https://cdn.example.com/report.pdf', title: 'Q3 report', kind: 'pdf' as const, kindLabel: 'PDF', openLabel: 'Open' }
    expect(readMediaWidget(mediaWidgetCode(input))).toEqual(input)
  })

  it('refuses anything else', () => {
    expect(readMediaWidget('')).toBeNull()
    expect(readMediaWidget('export function render(){ const media = {"url":"x","title":"t","kind":"video","kindLabel":"V","openLabel":"O"}; }')).toBeNull()
  })
})
