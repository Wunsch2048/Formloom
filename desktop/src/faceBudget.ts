import type { Data, Side } from './types'

export const faceLimit = (side: Side) => side === 'front' || side === 'rear' ? 1000 : 3000
export const recommendedFaceBudget = (side: Side) => Math.min(2500, faceLimit(side))

export function initialFaceBudget(side: Side, face: Data, max: number) {
  const saved = face.budget
  // Before artwork is attached the service initializes each face to its physical limit.
  const isDefault = !Number.isInteger(saved) || (!face.asset_id && saved === faceLimit(side))
  const preferred = isDefault ? recommendedFaceBudget(side) : saved
  return Math.min(preferred, max)
}
