/** Inline style for a profile accent ring around an avatar. */
export function profileAccentRingStyle(color: string | null | undefined): Record<string, string> | undefined {
  if (!color) return undefined
  return { boxShadow: `0 0 0 2px ${color}` }
}
