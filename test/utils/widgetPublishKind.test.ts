import { describe, expect, it } from 'vitest'
import { cameraWidgetCode } from '~/utils/dashboard/cameraWidget'
import { embedWidgetCode } from '~/utils/dashboard/embedWidget'
import { fileWidgetCode } from '~/utils/dashboard/fileWidget'
import { imageWidgetCode } from '~/utils/dashboard/imageWidget'
import { mediaWidgetCode } from '~/utils/dashboard/mediaWidget'
import { pcWidgetCode } from '~/utils/dashboard/pcWidget'
import { isCodeWidget, widgetPublishKind } from '~/utils/dashboard/widgetPublishKind'

describe('widgetPublishKind', () => {
  it('treats authored code as a shelf listing', () => {
    expect(widgetPublishKind('export async function render(ctx) { ctx.mount.textContent = "hi" }'))
      .toBe('code')
    expect(isCodeWidget('export function render(){}')).toBe(true)
  })

  it('treats the Insert website starter as a community post', () => {
    expect(widgetPublishKind(embedWidgetCode({ url: 'https://example.com/' }))).toBe('website')
    expect(isCodeWidget(embedWidgetCode({ url: 'https://example.com/' }))).toBe(false)
  })

  it('treats a recognised media URL as a video/audio post', () => {
    expect(widgetPublishKind(embedWidgetCode({ url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE' })))
      .toBe('media')
  })

  it('treats a dropped photo as an image post', () => {
    expect(widgetPublishKind(imageWidgetCode({
      url: 'https://cdn.example/mood.png',
      title: 'Mood board'
    }))).toBe('image')
  })

  it('treats the camera starter as anything-else, not code', () => {
    expect(widgetPublishKind(cameraWidgetCode())).toBe('other')
    expect(isCodeWidget(cameraWidgetCode())).toBe(false)
  })

  it('treats an uploaded file as a starter, not code (posts, never sold)', () => {
    expect(widgetPublishKind(fileWidgetCode({ path: 'assets/report.pdf' }))).toBe('file')
    expect(widgetPublishKind(mediaWidgetCode({ url: 'https://cdn.example/a.pdf', title: 'a.pdf', kind: 'pdf' })))
      .toBe('file')
    expect(isCodeWidget(fileWidgetCode({ path: 'assets/report.pdf' }))).toBe(false)
  })

  it('treats a PC as bound to its account, like a phone', () => {
    expect(widgetPublishKind(pcWidgetCode({ vmId: 'vm-1', os: 'ubuntu' }))).toBe('pc')
    expect(isCodeWidget(pcWidgetCode({ vmId: 'vm-1' }))).toBe(false)
  })

  it('treats an empty widget as anything-else', () => {
    expect(widgetPublishKind('')).toBe('other')
    expect(widgetPublishKind(null)).toBe('other')
  })

  it('does not treat a model-written embed as a website starter', () => {
    const code = `export async function render(ctx) {
  await ctx.embed.web({ url: 'https://example.com/', title: 'Desk' })
}`
    expect(widgetPublishKind(code)).toBe('code')
  })
})
