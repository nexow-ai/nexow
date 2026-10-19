// Viewport clamp for the hand-rolled context menu (UiContextMenu).
//
// Coordinates are layout px: the caller divides client px by the UI zoom first
// (see useUiZoomFactor). A side flyout is the desktop shape. It only survives
// when a whole second column fits; otherwise the submenu becomes a sheet laid
// over the parent panel, which is the only shape that stays tappable on a phone.

export const CONTEXT_MENU_MARGIN = 8
const CURSOR_INSET = 6
const FLYOUT_GAP = 4
/** min-w-44. A side column narrower than this is not a usable submenu. */
export const CONTEXT_MENU_FLYOUT_MIN = 176
/**
 * Portrait phones top out around 430 CSS px. Below this width a second column
 * never fits beside the menu, so don't even try — the sheet is the menu.
 */
export const CONTEXT_MENU_SHEET_BELOW = 560

export interface MenuFrame {
  width: number
  height: number
  maxWidth: number
  maxHeight: number
}

export function menuFrame(width: number, height: number, margin = CONTEXT_MENU_MARGIN): MenuFrame {
  return {
    width,
    height,
    maxWidth: Math.max(0, width - margin * 2),
    maxHeight: Math.max(0, height - margin * 2)
  }
}

function clamp(v: number, min: number, max: number) {
  // A menu taller than the viewport makes max < min. Pin to the top margin
  // rather than letting the smaller bound win and shove it off the top.
  if (max < min) return min
  return Math.min(Math.max(v, min), max)
}

export function placeMenuPanel(
  cursorX: number,
  cursorY: number,
  size: { width: number, height: number },
  frame: MenuFrame,
  margin = CONTEXT_MENU_MARGIN
) {
  const w = Math.min(Math.max(size.width, 0), frame.maxWidth)
  const h = Math.min(Math.max(size.height, 0), frame.maxHeight)
  return {
    x: clamp(cursorX, margin, frame.width - w - margin),
    y: clamp(cursorY - CURSOR_INSET, margin, frame.height - h - margin)
  }
}

export interface SubmenuPlaceInput {
  anchor: { left: number, right: number, top: number }
  panel: { left: number, top: number, width: number, height: number }
  /** Measured submenu box. Width 0 is treated as FLYOUT_MIN so the first
   *  paint doesn't claim a column that the real menu won't fit in. */
  size: { width: number, height: number }
  frame: MenuFrame
  /** Force the sheet (narrow viewport). A wide viewport still sheets when
   *  neither side of the anchor has a full column. */
  sheet: boolean
}

export interface SubmenuPlace {
  mode: 'flyout' | 'sheet'
  x: number
  y: number
  /** Sheet covers the parent; 0 for a flyout, which sizes to its content. */
  width: number
  minHeight: number
}

export function placeSubmenu(input: SubmenuPlaceInput, margin = CONTEXT_MENU_MARGIN): SubmenuPlace {
  const { frame, anchor, panel, size } = input
  const needed = Math.min(
    Math.max(size.width, CONTEXT_MENU_FLYOUT_MIN),
    frame.maxWidth || CONTEXT_MENU_FLYOUT_MIN
  )
  const height = Math.min(Math.max(size.height, 0), frame.maxHeight)

  const sheet = (): SubmenuPlace => {
    const width = Math.min(Math.max(panel.width, 0), frame.maxWidth)
    const minHeight = Math.min(Math.max(panel.height, 0), frame.maxHeight)
    const usedW = Math.max(width, Math.min(needed, frame.maxWidth))
    const usedH = Math.max(height, minHeight)
    return {
      mode: 'sheet',
      x: clamp(panel.left, margin, frame.width - Math.min(usedW, frame.maxWidth) - margin),
      y: clamp(panel.top, margin, frame.height - Math.min(usedH, frame.maxHeight) - margin),
      width,
      minHeight
    }
  }

  if (input.sheet) return sheet()

  const rightX = anchor.right + FLYOUT_GAP
  if (frame.width - margin - rightX >= needed) {
    return {
      mode: 'flyout',
      x: rightX,
      y: clamp(anchor.top - 4, margin, frame.height - height - margin),
      width: 0,
      minHeight: 0
    }
  }

  const leftX = anchor.left - needed - FLYOUT_GAP
  if (leftX >= margin) {
    return {
      mode: 'flyout',
      x: leftX,
      y: clamp(anchor.top - 4, margin, frame.height - height - margin),
      width: 0,
      minHeight: 0
    }
  }

  return sheet()
}
