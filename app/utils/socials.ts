/** Official Nexow profiles — same set as nexow-web hero/footer. */
export const NEXOW_SOCIALS = [
  { id: 'x', label: 'X', href: 'https://x.com/xnexow', icon: 'i-simple-icons-x' },
  { id: 'discord', label: 'Discord', href: 'https://discord.gg/zgcSqk3Cw', icon: 'i-simple-icons-discord' },
  { id: 'telegram', label: 'Telegram', href: 'https://t.me/+SEl5TPML3nM2Zjk0', icon: 'i-simple-icons-telegram' },
  { id: 'tiktok', label: 'TikTok', href: 'https://tiktok.com/@nexow.ai', icon: 'i-simple-icons-tiktok' },
  { id: 'instagram', label: 'Instagram', href: 'https://www.instagram.com/nexow.ai', icon: 'i-simple-icons-instagram' },
  { id: 'linkedin', label: 'LinkedIn', href: 'https://www.linkedin.com/company/nexow-ai/', icon: 'i-simple-icons-linkedin' },
  { id: 'youtube', label: 'YouTube', href: 'https://www.youtube.com/channel/UCOUPVaMmws_HztU3NDC7zDg', icon: 'i-simple-icons-youtube' },
  { id: 'skool', label: 'Skool', href: 'https://www.skool.com/@nexow-inc-5282', icon: '' },
  { id: 'github', label: 'GitHub', href: 'https://github.com/nexow-ai', icon: 'i-simple-icons-github' },
] as const

export type NexowSocial = (typeof NEXOW_SOCIALS)[number]
