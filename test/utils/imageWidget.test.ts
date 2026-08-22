import { describe, expect, it } from 'vitest'
import { imageWidgetCode, imageWidgetTitle, readImageWidget } from '~/utils/dashboard/imageWidget'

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

describe('readImageWidget', () => {
  it('reads back what the photo-drop tile wrote', () => {
    const input = {
      url: 'https://example.supabase.co/storage/v1/object/public/profile-posts/u/dashboard-media/mood.png',
      title: 'Mood board'
    }
    expect(readImageWidget(imageWidgetCode(input))).toEqual(input)
  })

  it('returns null for anything the tile itself did not write', () => {
    expect(readImageWidget('export function render(){}')).toBeNull()
    expect(readImageWidget(imageWidgetCode({
      url: 'https://cdn.example/mood.png',
      title: 'Mood board'
    }) + '\n// edited')).toBeNull()
  })
})
