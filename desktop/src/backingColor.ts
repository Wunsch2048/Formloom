import { api } from './api'
import type { Data, Side } from './types'

const colorKey = (id: string, side: string) =>
  'formloom.backingColor.' + id + '.' + side

function safeGetStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage can be full or restricted; keep the session usable.
  }
}

function safeRemoveStorage(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    // Storage can be restricted; ignore cleanup errors.
  }
}

export function rememberBackingColor(
  project: string,
  side: string,
  color: string,
) {
  safeSetStorage(colorKey(project, side), color)
}

export function clearBackingColor(project: string, side: string) {
  safeRemoveStorage(colorKey(project, side))
  safeRemoveStorage(colorKey(project, side) + '.applied')
}
export function leafCount(layers: Data[]): number {
  return layers.reduce(
    (n, layer) => n + (layer.type === 'group' ? leafCount(layer.children) : 1),
    0,
  )
}
export async function applyBackingColor(
  project: Data,
  side: Side,
  color?: string,
): Promise<Data> {
  const face = project.faces[side]
  const spec = face.backing
  if (!face.accepted || !spec || !['shadow', 'soft'].includes(spec.config.mode))
    return project
  const hex = color || safeGetStorage(colorKey(project.id, side))
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return project
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const savedKey = colorKey(project.id, side) + '.applied'
  const signature = JSON.stringify([
    face.accepted.job,
    spec.drawing,
    hex.toUpperCase(),
  ])
  if (
    face.accepted.editor_artifact &&
    safeGetStorage(savedKey) === signature
  )
    return project
  if (!face.accepted.editor_artifact && spec.rgb?.join() === rgb.join())
    return project
  const doc = await api('/editor/documents', {
    source: { kind: 'project_face', project: project.id, side },
  })
  const layers: Data[] = doc.layers
  const backing = layers[0]
  if (
    layers.length < 2 ||
    backing.type !== 'group' ||
    layers[1].type !== 'group' ||
    leafCount(backing.children) !== spec.layers ||
    !backing.children.every(
      (n: Data) =>
        !n.is_mask &&
        (spec.config.mode === 'soft'
          ? n.type === 228
          : [101, 103].includes(n.type)),
    )
  )
    throw Error('当前底影子组已重新编辑，请在贴图编辑器内确认颜色')
  let changed = false
  const recolor = (rows: Data[]) =>
    rows.forEach((layer) => {
      if (layer.type === 'group') recolor(layer.children)
      else if (!layer.is_mask && layer.color.join() !== rgb.join()) {
        layer.color = rgb
        changed = true
      }
    })
  recolor(backing.children)
  if (!changed) {
    safeSetStorage(savedKey, signature)
    return project
  }
  const path = '/editor/documents/' + doc.id
  const saved = await api(path + '/layers', { revision: doc.revision, layers })
  await api(path + '/writeback', { revision: saved.revision, name: 'FLback' })
  safeSetStorage(savedKey, signature)
  return api('/projects/' + project.id)
}
