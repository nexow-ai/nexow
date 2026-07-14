import { describe, expect, it } from 'vitest'
import { imageWidgetCode, imageWidgetTitle } from '~/utils/dashboard/imageWidget'

describe('imageWidget', () => {
  it('derives a readable widget title from a dropped file name', () => {
    expect(imageWidgetTitle('Mood board.png')).toBe('Mood board')
    expect(imageWidgetTitle('   ')).toBe('Image')
  })

  it('embeds the provided image URL as widget source code', () => {
    const code = imageWidgetCode({
      url: 'https://example.supabase.co/storage/v1/object/public/profile-posts/u/dashboard-media/mood.png',
      title: 'Mood board'
    })

    expect(code).toContain('export async function render(ctx)')
    expect(code).toContain('https://example.supabase.co/storage/v1/object/public/profile-posts/u/dashboard-media/mood.png')
    expect(code).toContain('object-fit:contain')
    expect(code).not.toContain('data:image/')
  })
})
