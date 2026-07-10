export interface ProfileSticker {
  id: string
  label: string
  src: string
}

export const PROFILE_STICKERS: ProfileSticker[] = [
  { id: 'star', label: 'Star', src: '/stickers/star.svg' },
  { id: 'rocket', label: 'Rocket', src: '/stickers/rocket.svg' },
  { id: 'heart', label: 'Heart', src: '/stickers/heart.svg' },
  { id: 'sparkle', label: 'Sparkle', src: '/stickers/sparkle.svg' }
]

export function profileStickerById(id: string): ProfileSticker | undefined {
  return PROFILE_STICKERS.find((sticker) => sticker.id === id)
}
