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

export function isUltraCard(card: Card): boolean {
  if (card.faceExport) {
    const editableLayers =
      typeof card.meta?.editableGroupLayers === 'number'
        ? card.meta.editableGroupLayers
        : card.layers
    return editableLayers > 3000
  }
  return Boolean(card.meta?.splitId && card.layers > 3000)
}

export function trimUtf16Units(raw: string, maxUnits = 11): string {
  const cleaned = (raw || '').replace(/[\x00-\x1F\x7F-\x9F]/g, '').trim()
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
    return base || trimUtf16Units(card.label, 11) || '作品'
  }
  let suffix = ''
  if (card.faceExport && card.side) {
    suffix = '-' + (SIDE_SHORT[card.side] || String(index + 1).slice(0, 2))
  } else if (card.meta?.splitId && card.side) {
    const numMatch = String(card.meta?.section || card.label).match(/\d+/)
    const digits = numMatch ? numMatch[0].slice(-2) : String(index + 1).slice(-2)
    suffix = '-' + (SIDE_SHORT[card.side] || '') + digits
  } else {
    suffix = '-' + String(index + 1).slice(-3)
  }
  if (suffix.length > 4) suffix = suffix.slice(0, 4)
  const maxBase = Math.max(1, 11 - suffix.length)
  const head = trimUtf16Units(base || card.label || '作品', maxBase) || '作品'
  return trimUtf16Units(head + suffix, 11) || '作品'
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
async function sha256Hex(data: Uint8Array): Promise<string> {
  const view = data.buffer instanceof ArrayBuffer
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data)
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', view)
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  }
  // Pure JS SHA-256 fallback for non-secure test contexts.
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ])
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const bitLen = view.length * 8
  const paddedLen = Math.ceil((view.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(view)
  buf[view.length] = 0x80
  const dv = new DataView(buf.buffer)
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false)
  const W = new Uint32Array(64)
  const r = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = r(W[i - 15], 7) ^ r(W[i - 15], 18) ^ (W[i - 15] >>> 3)
      const s1 = r(W[i - 2], 17) ^ r(W[i - 2], 19) ^ (W[i - 2] >>> 10)
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const S1 = r(e, 6) ^ r(e, 11) ^ r(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0
      const S0 = r(a, 2) ^ r(a, 13) ^ r(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0
  }
  return Array.from(H, (n) => n.toString(16).padStart(8, '0')).join('')
}

export function fileName(name: string) {
  const sanitized = (name || '').replace(/[<>:"/\\|?*\x00-\x1F\x7F-\x9F]/g, '_')
  let truncated = ''
  for (const ch of sanitized) {
    if (truncated.length + ch.length > 80) break
    truncated += ch
  }
  const clean = truncated.replace(/[ .]+$/, '')
  if (!clean) return 'Formloom'
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(clean)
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
  const ultra = cards.find(isUltraCard)
  if (ultra) {
    if (ultra.faceExport && Number(ultra.meta?.markLayers ?? 0) > 0) {
      throw Error('高层数立绘不支持与挂载车标同面导出，请先移出挂载车标')
    }
    if (!project || ultra.project !== project.id || ultra.blocked || merge || cards.length !== 1 || limit !== 3000)
      throw Error('请单独选择一幅高层数立绘，按对齐图组导出')
    const stem = customNames?.[ultra.id]?.trim() || name.trim() || 'Formloom'
    let zip: Uint8Array
    if (ultra.faceExport) {
      zip = await bytes('/projects/' + project.id + '/faces/' + ultra.side + '/aligned?revision=' +
        project.revision + '&name=' + encodeURIComponent(stem))
    } else {
      const job = ultra.meta?.jobs?.[ultra.meta?.section]
      if (!job) throw Error('分区缺少实际生成任务')
      const latestProject = await api('/projects/' + project.id)
      const vehicle = latestProject.vehicle
      const info = await api('/projects/' + project.id + '/vehicle-split/' + ultra.meta?.splitId + '/export', { jobs: ultra.meta?.jobs })
      const full = unzipSync(await bytes(info.download_url))
      if (!full?.['placement.json']) throw Error('分区交付缺少正式摆位清单')
      const placement = JSON.parse(strFromU8(full['placement.json']))
      const entry = placement.sections?.[ultra.meta?.section]
      if (!entry) throw Error('分区与正式清单不符')
      if (
        placement.project !== project.id ||
        placement.split !== ultra.meta?.splitId ||
        placement.vehicle_ordinal !== vehicle?.ordinal ||
        (placement.kit ?? 'stock') !== (vehicle?.kit ?? 'stock') ||
        appearanceKey(placement.appearance) !== appearanceKey(vehicle?.appearance)
      ) {
        throw Error('该分区属于其他车壳或改件方案，请重新准备分区')
      }
      if ((entry.job ?? entry.job_id) && job !== (entry.job ?? entry.job_id)) {
        throw Error('分区生成任务与交付不符')
      }
      zip = full['groups/' + ultra.meta?.section + '/aligned.zip']
      if (!zip) throw Error('分区对齐组已变化，请刷新')
    }
    const manifest = JSON.parse(strFromU8(unzipSync(zip)['alignment.json']))
    const expectedUltraLayers = ultra.faceExport
      ? Number(ultra.meta?.editableGroupLayers ?? ultra.layers)
      : ultra.layers
    if (manifest.layers !== expectedUltraLayers) throw Error('交付层数已变化，请刷新')
    const nameOverrides: Record<string, string> = {}
    manifest.groups.forEach((g: Data, i: number) => {
      const suffix = '-' + (i + 1)
      const head = trimUtf16Units(stem, Math.max(1, 11 - suffix.length)) || '作品'
      nameOverrides[g.path + 'C_group'] = head + suffix
    })
    return { zip, name: fileName(stem) + '.zip', nameOverrides, notes: [manifest.instruction] as string[] }
  }
  const exceedsLimit = (v: Card) => {
    if (v.faceExport && typeof v.meta?.editableGroupLayers === 'number') {
      return v.meta.editableGroupLayers > limit
    }
    return v.layers > limit
  }
  if (!cards.length || cards.some((v) => v.blocked || exceedsLimit(v)))
    throw Error('请选择安全层数以内且通过预检的内容')
  if (merge && !validName(name)) throw Error('合包名称须为 1–11 个字符')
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
    try {
      for (const side of sides) latest = await applyBackingColor(latest, side)
    } finally {
      if (latest.revision !== project.revision) refresh(latest)
    }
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
          const head = suffix ? (trimUtf16Units(custom, Math.max(1, 11 - suffix.length)) || '作品') : custom
          const title = suffix ? head + suffix : head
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
  if (merge && (expected<1 || expected>limit)) throw Error('所选实际层数超出单组范围')
  const zipName = fileName(name) + '.zip'
  const notes = [...new Set(surfaces.map(item => item.vehicle_surface.note)
    .filter((value): value is string => typeof value === 'string' && value.length > 0))]
  if (!merge && chunks.length === 1) {
    const seenSingle = new Set<string>()
    for (const title of Object.values(chunks[0].nameMap)) {
      const key = title.toLowerCase()
      if (seenSingle.has(key)) throw Error(`存在重复的游戏内名称「${title}」，请修改后再导出`)
      seenSingle.add(key)
    }
    return { zip: chunks[0].zip, name: zipName, notes, nameOverrides: chunks[0].nameMap }
  }
  if (!merge) {
    const files: Record<string, Uint8Array> = {}
    const nameOverrides: Record<string, string> = {}
    const seenTitles = new Set<string>()
    const selectionEntries: { label: string; layers: number; path: string; sha256: string }[] = []
    for (let i = 0; i < chunks.length; i++) {
      const p = chunks[i]
      const entryName = String(i + 1).padStart(2, '0') + '-' + fileName(p.label) + '.zip'
      files[entryName] = p.zip
      for (const [innerPath, title] of Object.entries(p.nameMap)) {
        const key = title.toLowerCase()
        if (seenTitles.has(key)) {
          throw Error(`存在重复的游戏内名称「${title}」，请区分后再导出或写入`)
        }
        seenTitles.add(key)
        nameOverrides[entryName + '/' + innerPath] = title
      }
      selectionEntries.push({
        label: p.label,
        layers: p.layers,
        path: entryName,
        sha256: await sha256Hex(p.zip),
      })
    }
    files['selection.json'] = strToU8(
      JSON.stringify(
        {
          schema: 1,
          layers: expected,
          entries: selectionEntries,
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
    const chunkDocs: Data[] = []
    for (const group of chunk.groups) {
      chunkDocs.push(
        await api('/editor/documents/imports', { source: { kind: 'c_group', data_base64: asBase64(group) } }),
      )
    }
    let chunkTotal = chunkDocs.reduce((sum, d) => sum + countLayers(d.layers || []), 0)
    if (chunkDocs.length === 1 && chunk.layers >= 1 && chunk.layers < 3 && chunkTotal === 3) {
      const list = Array.isArray(chunkDocs[0].layers) ? [...chunkDocs[0].layers] : []
      while (
        list.length > chunk.layers &&
        list[list.length - 1]?.type === 101 &&
        Number(list[list.length - 1]?.alpha ?? 255) <= 0 &&
        !list[list.length - 1]?.is_mask
      ) {
        list.pop()
      }
      chunkDocs[0] = { ...chunkDocs[0], layers: list }
      chunkTotal = countLayers(list)
    }
    docs.push(...chunkDocs)
  }
  const layers = docs.map((d, i) => sourceGroup(d.layers, i)),
    total = countLayers(layers)
  if (total !== expected || total > limit || total < 1)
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
