import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { api, bytes, readExportBundle } from './api'
import type { Data, DeliveryItem, Side } from './types'
import {
  countLayers,
  openDocument,
  publishDocument,
  sourceGroup,
  validName,
} from './editorModel'
import { applyBackingColor } from './backingColor'
import { appearanceKey } from './Appearance'
import { faceNames } from './errorMessages'
export { faceNames }
export type Card = DeliveryItem & { blocked?: string; faceExport?: boolean }
type Payload = {
  label: string
  zip: Uint8Array
  groups: Uint8Array[]
  layers: number
  nameMap: Record<string, string>
}

const SIDE_SHORT: Record<Side, string> = {
  left: '左',
  right: '右',
  front: '前',
  rear: '后',
  top_rear: '顶',
}

export function trimUtf16Units(raw: string, maxUnits = 11): string {
  const cleaned = (raw || '').replace(/[\x00-\x1F\\/:*?"<>|]/g, '').trim()
  let out = ''
  for (const ch of cleaned) {
    if (out.length + ch.length > maxUnits) break
    out += ch
  }
  return out.trim()
}

export function deriveGameGroupName(prefix: string, card: Card, index: number, total: number): string {
  const base = trimUtf16Units(prefix, 11)
  if (total <= 1) {
    return base || trimUtf16Units(card.label, 11) || 'Formloom'
  }
  let suffix = ''
  if (card.faceExport && card.side) {
    suffix = '-' + (SIDE_SHORT[card.side] || String(index + 1))
  } else if (card.meta?.splitId && card.side) {
    const numMatch = String(card.meta?.section || card.label).match(/\d+/)
    suffix = '-' + (SIDE_SHORT[card.side] || '') + (numMatch ? numMatch[0] : String(index + 1))
  } else {
    suffix = '-' + String(index + 1)
  }
  if (!base) {
    return trimUtf16Units(card.label, 11) || trimUtf16Units('贴图' + suffix, 11)
  }
  const maxBase = Math.max(1, 11 - suffix.length)
  const head = trimUtf16Units(base, maxBase)
  return head + suffix
}
export function asBase64(data: Uint8Array) {
  let s = ''
  for (let i = 0; i < data.length; i += 16384)
    s += String.fromCharCode(...data.subarray(i, i + 16384))
  return btoa(s)
}
export function fromBase64(encoded: string) {
  const bin = atob(encoded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
function mayMerge(header: Uint8Array | undefined) {
  if (!header || header.byteLength < 8) return false
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  if (view.getUint32(0, true) !== 7) return false
  const end = 8 + 2 * view.getUint32(4, true)
  const owner = end + 4
  const section = owner + 60
  return section + 33 === header.byteLength && view.getUint32(end, true) === 0 &&
    view.getUint32(owner + 16, true) === 2 && header.subarray(owner + 4, owner + 16).every(n => n === 0) &&
    header.subarray(owner + 20, section).every(n => n === 0) &&
    header[section] === 1 && header[section + 1] === 2
}

function verifyMergeHeaders(zip: Uint8Array) {
  const files = unzipSync(zip)
  for (const path of Object.keys(files).filter(key => /(^|\/)C_group$/.test(key))) {
    if (!mayMerge(files[path.slice(0, -'C_group'.length) + 'header']))
      throw Error('含署名或来源不明的图组，请关闭合并后单独导出')
  }
}

function nativeGroups(zip: Uint8Array) {
  const files = unzipSync(zip),
    keys = Object.keys(files).filter((k) => /(^|\/)C_group$/.test(k))
  if (!keys.length) throw Error('交付压缩包中缺少原生图组')
  return keys.map((k) => files[k])
}
export function fileName(name: string) {
  const clean = name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/[ .]+$/, '')
    .slice(0, 80)
  if (!clean) return 'Formloom'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(clean)
    ? 'FL_' + clean
    : clean
}
export async function prepareExport(
  cards: Card[],
  project: Data | null,
  merge: boolean,
  name: string,
  limit: number,
  refresh: (p: Data) => void,
  customNames?: Record<string, string>,
) {
  const ultra = cards.find(c => c.layers > 3000 && (c.faceExport || c.meta?.splitId))
  if (ultra) {
    if (!project || ultra.project !== project.id || ultra.blocked || merge || cards.length !== 1 || limit !== 3000)
      throw Error('请单独选择一幅高层数立绘，按对齐图组导出')
    const stem = customNames?.[ultra.id] || name || 'Formloom'
    let zip: Uint8Array
    if (ultra.faceExport) {
      zip = await bytes('/projects/' + project.id + '/faces/' + ultra.side + '/aligned?revision=' +
        project.revision + '&name=' + encodeURIComponent(stem))
    } else {
      const info = await api('/projects/'+project.id+'/vehicle-split/'+ultra.meta?.splitId+'/export', {jobs:ultra.meta?.jobs})
      const full = unzipSync(await bytes(info.download_url))
      zip = full['groups/'+ultra.meta?.section+'/aligned.zip']
      if (!zip) throw Error('分区对齐组已变化，请刷新')
    }
    const manifest = JSON.parse(strFromU8(unzipSync(zip)['alignment.json']))
    if (manifest.layers !== ultra.layers) throw Error('交付层数已变化，请刷新')
    const nameOverrides: Record<string,string> = {}
    manifest.groups.forEach((g: Data, i: number) => {
      nameOverrides[g.path+'C_group'] = trimUtf16Units(stem,8)+'-'+(i+1)
    })
    return {zip, name:fileName(stem)+'.zip', nameOverrides, notes:[manifest.instruction] as string[]}
  }
  if (!cards.length || cards.some((v) => v.blocked || v.layers > limit))
    throw Error('请选择安全层数以内且通过预检的内容')
  if (merge && !validName(name)) throw Error('合包名称须为 1–11 个 UTF-16 单元')
  const currentSplits = new Map<string, Promise<Data>>()
  const sides = cards.filter((v) => v.faceExport).map((v) => v.side!)
  const chunks: Payload[] = []
  const surfaces: Data[] = []
  const references: Record<string, Uint8Array> = {}
  function retainSurface(manifest: Data, files: Record<string, Uint8Array>) {
    const surface = manifest.vehicle_surface
    if (!surface) return
    const folder = 'surface/' + (surfaces.length + 1)
    const path = typeof manifest.preview === 'string' ? manifest.preview : manifest.preview?.path
    const copy = (src: string | undefined, name: string) => {
      if (!src) return undefined
      if (!files[src]) throw Error('车壳参照与导出清单不符')
      references[folder + '/' + name] = files[src]
      return folder + '/' + name
    }
    surfaces.push({
      project: manifest.project, vehicle_ordinal: manifest.vehicle_ordinal, kit: manifest.kit,
      appearance: manifest.appearance, assembly: manifest.assembly, face: manifest.face, section: manifest.section,
      vehicle_surface: { ...surface, mask: copy(surface.mask, 'paintable.png') },
      preview: copy(path, 'preview.png'),
    })
  }
  const splitCards = cards.filter(card => card.meta?.splitId)
  let vehicle = project?.vehicle
  if (splitCards.length) {
    if (!project || splitCards.some(card => card.project !== project.id)) throw Error('分区与当前工程不符')
    vehicle = (await api('/projects/' + project.id)).vehicle
  }
  if (project && sides.length) {
    let latest = await api('/projects/' + project.id)
    if (latest.revision !== project.revision) {
      refresh(latest)
      throw Error('工程已更新，请复核当前选择后再导出')
    }
    for (const side of sides) latest = await applyBackingColor(latest, side)
    refresh(latest)
    const checks = await api(
      '/projects/' +
        latest.id +
        '/export-preflight?revision=' +
        latest.revision,
    )
    for (const side of sides) {
      const f = checks.faces[side],
        card = cards.find((c) => c.faceExport && c.side === side)!
      if (
        f.status !== 'ready' ||
        Number(f.editable_group_layers ?? 0) + f.mark_layers !== card.layers
      )
        throw Error(faceNames[side] + ' 图层或预检状态已变化，请复核后导出')
    }
    const receipt = await api('/projects/' + latest.id + '/export', {
      revision: latest.revision,
      faces: sides,
    })
    const zip = await readExportBundle(receipt.folder),
      files = unzipSync(zip)
    const groups: Uint8Array[] = []
    const faceNameMap: Record<string, string> = {}
    let layers = 0
    for (const side of sides) {
      const face = receipt.faces[side],
        manifest = JSON.parse(strFromU8(files[face.placement])),
        sideCard = cards.find((c) => c.faceExport && c.side === side)
      retainSurface(manifest, files)
      layers += face.layers
      const folders = [
        manifest.game_group?.folder,
        ...(manifest.marks ?? []).map((m: Data) => m.folder),
      ].filter(Boolean)
      for (const folder of folders) {
        const raw = files[folder + '/C_group']
        if (!raw) throw Error('工程交付缺少已登记图组')
        groups.push(raw)
      }
      const custom = sideCard ? customNames?.[sideCard.id]?.trim() : ''
      if (custom && !merge) {
        const targets = manifest.game_group?.folder
          ? [manifest.game_group.folder]
          : [...new Set<string>(folders)]
        if (!targets.length) throw Error('车面缺少可命名的图组')
        targets.forEach((folder, i) => {
          const key = folder + '/C_group'
          // A shared physical group has one header, even across several faces.
          if (Object.hasOwn(faceNameMap, key)) return
          const suffix = targets.length > 1 ? '-' + (i + 1) : ''
          const title = suffix ? trimUtf16Units(custom, 11 - suffix.length) + suffix : custom
          if (Object.values(faceNameMap).some(n => n.toLowerCase() === title.toLowerCase()))
            throw Error('车面图组名称重复，请缩短或区分各面名称')
          faceNameMap[key] = title
        })
      }
    }
    chunks.push({ label: '车面工程', zip, groups, layers, nameMap: faceNameMap })
  }
  for (const card of cards.filter((c) => !c.faceExport)) {
    let zip: Uint8Array
    let cardLayers=card.layers
    if (card.meta?.splitId) {
      // A split download contains every planned section. Bind a single checked section to its own native group.
      const job = card.meta.jobs?.[card.meta.section]
      if (!job) throw Error('分区缺少实际生成任务')
      const path='/projects/'+project?.id+'/vehicle-split/'+card.meta.splitId+'/export'
      let receipt=currentSplits.get(path)
      if (!receipt) {
        receipt=api(path,{ jobs:card.meta.jobs })
        currentSplits.set(path,receipt)
      }
      const latest=await receipt
      const all=unzipSync(await bytes(latest.download_url)),section=card.meta.section
      if (!all?.['placement.json']) throw Error('分区交付缺少正式摆位清单')
      const full = JSON.parse(strFromU8(all['placement.json'])),
        entry = full.sections?.[section],
        files: Record<string, Uint8Array> = {}
      if (!entry) throw Error('分区与正式清单不符')
      cardLayers=Number(entry.layers)
      if (!Number.isInteger(cardLayers) || cardLayers<3 || cardLayers>limit)
        throw Error('分区补画后实际层数超出安全范围')
      if (full.project !== project?.id || full.split !== card.meta.splitId ||
          full.vehicle_ordinal !== vehicle?.ordinal || (full.kit ?? 'stock') !== (vehicle?.kit ?? 'stock') ||
          appearanceKey(full.appearance) !== appearanceKey(vehicle?.appearance))
        throw Error('该分区属于其他车壳或改件方案，请重新准备分区')
      if ((entry.job ?? entry.job_id) && job !== (entry.job ?? entry.job_id))
        throw Error('分区生成任务与交付不符')
      for (const n of ['C_group', 'header', 'thumb.webp']) {
        const raw = all['groups/' + section + '/' + n]
        if (!raw) throw Error('分区缺少原生三件')
        files['group/' + n] = raw
      }
      const placement: Data = {
            schema: 'formloom.desktop-split-section/1',
            project: full.project,
            split: full.split,
            project_revision: full.project_revision,
            vehicle_ordinal: full.vehicle_ordinal,
            kit: full.kit,
            appearance: full.appearance,
            assembly: full.assembly ?? (full.appearance ? { base_kit: full.kit, status: 'unavailable' } : undefined),
            face: full.face,
            section,
            source: { ...entry, group: 'group', ...(entry.preview ? { preview: 'preview.png' } : {}) },
            canvas_size_px: full.canvas_size_px,
            crop_xyxy: full.crop_xyxy,
            placement_space: full.placement_space,
            editor_transform: full.editor_transform,
            lookup_sha256: full.lookup_sha256,
            calibration: full.calibration,
            vehicle_surface: full.vehicle_surface,
      }
      if (full.appearance) {
        const single = entry.preview ? all[entry.preview] : card.preview ? await bytes(card.preview) : undefined
        if (single) {
          placement.preview = 'preview.png'
          files[placement.preview] = single
        }
        placement.vehicle_surface ??= {
          status: 'archived', calibration: full.calibration ?? 'unavailable',
          lookup_sha256: full.lookup_sha256, working_input_projected: true,
          note: '此分区使用归档改件投影，游戏内需复核摆位。',
        }
      }
      files['placement.json'] = strToU8(JSON.stringify(placement, null, 2))
      retainSurface(placement, files)
      zip = zipSync(files, { level: 0 })
    } else if (card.meta?.externalZipBase64) zip = fromBase64(card.meta.externalZipBase64)
    else if (card.download) zip = await bytes(card.download)
    else if (card.meta?.document || card.source) {
      const itemTitle = customNames?.[card.id]?.trim()
      const useTitle = itemTitle && validName(itemTitle) ? itemTitle : 'FLitem'
      zip = card.meta?.document
        ? (await publishDocument(await openDocument(card.meta.document), useTitle)).zip
        : await bytes('/editor/documents/source-bundle', { source: card.source, name: useTitle })
    } else throw Error(card.label + ' 缺少可下载的原生图组')
    const chunkFiles = unzipSync(zip)
    const cGroupKeys = Object.keys(chunkFiles).filter((k) => /(^|\/)C_group$/.test(k))
    const chunkNameMap: Record<string, string> = {}
    const cardCustom = customNames?.[card.id]?.trim()
    if (cardCustom && cGroupKeys.length === 1) {
      chunkNameMap[cGroupKeys[0]] = cardCustom
    }
    chunks.push({
      label: card.label,
      zip,
      groups: nativeGroups(zip),
      layers: cardLayers,
      nameMap: chunkNameMap,
    })
  }
  if (!chunks.length) throw Error('没有可导出的内容')
  const expected=chunks.reduce((sum,chunk) => sum+chunk.layers,0)
  if (merge && (expected<3 || expected>limit)) throw Error('所选实际层数超出单组范围')
  const zipName = fileName(name) + '.zip'
  const notes = [...new Set(surfaces.map(item => item.vehicle_surface.note)
    .filter((value): value is string => typeof value === 'string' && value.length > 0))]
  if (!merge && chunks.length === 1)
    return { zip: chunks[0].zip, name: zipName, notes, nameOverrides: chunks[0].nameMap }
  if (!merge) {
    const files: Record<string, Uint8Array> = {}
    const nameOverrides: Record<string, string> = {}
    chunks.forEach((p, i) => {
      const entryName = String(i + 1).padStart(2, '0') + '-' + fileName(p.label) + '.zip'
      files[entryName] = p.zip
      for (const [innerPath, title] of Object.entries(p.nameMap)) {
        nameOverrides[entryName + '/' + innerPath] = title
      }
    })
    files['selection.json'] = strToU8(
      JSON.stringify(
        {
          layers: expected,
          entries: chunks.map((c) => ({ label: c.label, layers: c.layers })),
        },
        null,
        2,
      ),
    )
    return { zip: zipSync(files, { level: 0 }), name: zipName, notes, nameOverrides }
  }
  const docs: Data[] = []
  for (const chunk of chunks) {
    verifyMergeHeaders(chunk.zip)
    for (const group of chunk.groups)
      docs.push(
        await api('/editor/documents/imports', { source: { kind: 'c_group', data_base64: asBase64(group) } }),
      )
  }
  const layers = docs.map((d, i) => sourceGroup(d.layers, i)),
    total = countLayers(layers)
  if (total !== expected || total > limit || total < 3)
    throw Error('原生图组回读 ' + total + ' 层，与所选预算不符')
  const views = docs.map((d) => d.canvas)
  const minX = Math.min(...views.map((v) => v.center_x - v.world_width / 2)),
    maxX = Math.max(...views.map((v) => v.center_x + v.world_width / 2))
  const minY = Math.min(...views.map((v) => v.center_y - v.world_height / 2)),
    maxY = Math.max(...views.map((v) => v.center_y + v.world_height / 2))
  const world = Math.max(maxX - minX, maxY - minY, 1),
    canvas = {
      width: 512,
      height: 512,
      world_width: world,
      world_height: world,
      center_x: (maxX + minX) / 2,
      center_y: (maxY + minY) / 2,
      renderer: views.some((v) => v.renderer === 'portrait')
        ? 'portrait'
        : 'mesh',
    }
  const zip = await bytes('/editor/documents/merge-bundle', {
    name,
    layers,
    canvas,
  })
  if (surfaces.length) {
    references['placement-context.json'] = strToU8(JSON.stringify({
      schema: 'formloom.merge-placement-context/1', native_group_placement_applied: false, sources: surfaces,
    }, null, 2))
    return { zip: zipSync({ ...unzipSync(zip), ...references }, { level: 0 }), name: zipName, notes, nameOverrides: {} as Record<string, string> }
  }
  return { zip, name: zipName, notes, nameOverrides: {} as Record<string, string> }
}
