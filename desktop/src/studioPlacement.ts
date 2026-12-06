import type { Side } from './types'

export const placementFrame = { width: 640, height: 350 }

export function fitArtworkWidth(side: Side, [width, height]: number[]) {
  const top = side === 'top_rear'
  const sidePanel = side === 'left' || side === 'right'
  const maxWidth = top ? 0.72 : sidePanel ? 0.86 : 0.75
  const maxHeight = top ? 0.76 : sidePanel ? 0.72 : 0.67
  return Math.max(0.01, Math.floor(Math.min(maxWidth,
    maxHeight * placementFrame.height / placementFrame.width * width / height) * 100) / 100)
}
