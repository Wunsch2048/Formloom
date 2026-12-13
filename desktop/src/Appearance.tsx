import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { Choice, SelectMenu } from './controls'

export type Appearance = { car_body_id?: number | null; upgrades: Record<string, number> }

export function appearanceKey(value?: Appearance | null) {
  if (!value) return ''
  if (value.car_body_id == null && !Object.keys(value.upgrades).length) return ''
  return JSON.stringify([value.car_body_id ?? null, Object.entries(value.upgrades).sort()])
}

type DisplayName = { label: string; name_source?: 'game_exact' | 'game_preset' | 'game_category' | 'descriptive'; description?: string; text_key?: string }
type Option = DisplayName & { id: number; available: boolean; unavailable_reason?: string }
type Body = Omit<Option, 'id'> & { id: number | null; part_type: number; choice_id: number | null; stock: boolean; slot_label?: string }
type Part = Option & { default: boolean; requires: Record<string, number> }
type Catalog = { ordinal: number; bodies: Body[]; default_selection: Record<string, number>;
  slots: { part_type: number; label: string; options: Part[] }[] }

function menuOptions<T extends DisplayName & { available: boolean; unavailable_reason?: string }>(options: T[]) {
  const names = options.map(o => o.name_source ? o.label : '外观选项')
  const detailed = names.map((name, i) => {
    const detail = options[i].description?.trim()
    return detail && detail !== name && names.indexOf(name) !== names.lastIndexOf(name) ? name + ' · ' + detail : name
  })
  const seen = new Map<string, number>()
  return options.map((option, i) => {
    const base = detailed[i]
    const order = (seen.get(base) ?? 0) + 1
    seen.set(base, order)
    const sameName = detailed.indexOf(base) !== detailed.lastIndexOf(base)
    const source = { game_exact:'', game_preset:'（游戏预设）', game_category:'（游戏分类）', descriptive:'（外观描述）' }[option.name_source ?? 'descriptive'] ?? '（来源待核）'
    const name = base + (sameName ? ' · 样式 ' + order : '') + source
    const reason = option.available === false ? option.unavailable_reason || '资源缺失' : ''
    const detail = base === names[i] && option.description !== names[i] ? option.description : ''
    return { option, name: [name, reason].filter(Boolean).join(' · '),
      title: [name, detail, reason].filter(Boolean).join(' · ') }
  })
}

function effectiveChoices(catalog: Catalog, bodyId: number | null, upgrades: Record<string, number>) {
  const body = catalog.bodies.find(row => bodyId === null ? row.stock : row.id === bodyId)
  return { ...catalog.default_selection, ...upgrades, ...(body?.choice_id != null && { [body.part_type]:body.choice_id }) }
}

function fits(option: Part, choices: Record<string, number>) {
  return Object.entries(option.requires).every(([key, id]) => choices[key] === id)
}

export function AppearancePanel({ ordinal, value, onSave }: {
  ordinal: number
  value?: Appearance
  onSave: (next: Appearance) => Promise<unknown>
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [retry, setRetry] = useState(0)
  const [readError, setReadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const savingNow = useRef(false)
  useEffect(() => {
    const reload = () => { setCatalog(undefined); setRetry(n => n + 1) }
    window.addEventListener('formloom:vehicle-index', reload)
    return () => window.removeEventListener('formloom:vehicle-index', reload)
  }, [])
  useEffect(() => {
    if (catalog) return
    let current = true
    setReadError('')
    api<Catalog>('/vehicles/' + ordinal + '/appearance').then(result => {
      if (result.ordinal !== ordinal) throw Error('车型已切换，请重新读取改件。')
      if (current) setCatalog(result)
    }).catch(error => { if (current) setReadError(error instanceof Error ? error.message : String(error)) })
    return () => { current = false }
  }, [ordinal, catalog, retry])

  const body = value?.car_body_id ?? null
  const upgrades = value?.upgrades ?? {}
  async function save(next: Appearance) {
    if (savingNow.current || appearanceKey(next) === appearanceKey(value)) return
    savingNow.current = true
    setSaving(true)
    setSaveError('')
    try {
      await onSave(next)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      savingNow.current = false
      setSaving(false)
    }
  }
  function configure(nextBody: number | null, explicit: Record<string, number>) {
    if (!catalog) return
    const compatible = { ...explicit }
    for (const kit of catalog.bodies) delete compatible[kit.part_type]
    // Removing an incompatible part can change the prerequisites for other selected parts.
    let removed: boolean
    do {
      removed = false
      const choices = effectiveChoices(catalog, nextBody, compatible)
      for (const slot of catalog.slots) {
        const id = compatible[slot.part_type]
        if (id !== undefined && !slot.options.some(o => o.id === id && fits(o, choices) && o.available !== false)) {
          delete compatible[slot.part_type]
          removed = true
        }
      }
    } while (removed)
    void save({ car_body_id:nextBody, upgrades:compatible })
  }
  const modified = !!appearanceKey(value)
  const choices = catalog ? effectiveChoices(catalog, body, upgrades) : {}
  const bodyOptions = catalog?.bodies.filter(option => !option.stock) ?? []
  const bodyLabel = catalog?.bodies.find(option => option.slot_label)?.slot_label || '车身套件'
  const stockBodyName = catalog?.bodies.find(option => option.stock && option.name_source === 'game_exact')?.label || '原厂车身'
  const visibleSlots = (catalog?.slots ?? []).map(slot => ({
    slot,
    options: slot.options.filter(option => !option.default && fits(option, choices)),
  })).filter(entry => entry.options.length > 0)
  const hasAnyOptions = bodyOptions.length > 0 || visibleSlots.length > 0
  return <section className="appearance-panel" aria-busy={saving}>
    <div className="section-head appearance-head">
      <strong className="section-title">外观改件</strong>
      {modified ? (
        <button type="button" className="appearance-reset" disabled={saving} onClick={() => void save({ upgrades: {} })}>
          恢复原厂
        </button>
      ) : (
        <span className="appearance-state">原厂</span>
      )}
    </div>
    <div className="appearance-fields">
      {readError ? <div role="alert" className="appearance-note">{readError} <button type="button" className="btn-secondary" onClick={() => setRetry(n => n + 1)}>重试</button></div>
        : !catalog ? <span className="section-meta" role="status">正在读取改件…</span>
        : !hasAnyOptions ? <span className="section-meta">当前车型暂无可选改件</span> : null}
      {!!bodyOptions.length && <label className="appearance-field"><span data-tooltip={bodyLabel}>{bodyLabel}</span>
        <SelectMenu value={body ?? 'stock'} aria-label={bodyLabel} disabled={saving}
          onValueChange={raw => configure(raw === 'stock' ? null : Number(raw), upgrades)}>
          <Choice value="stock" title={stockBodyName}>{stockBodyName}</Choice>
          {menuOptions(bodyOptions).map(({ option, name, title }) => <Choice key={option.choice_id} value={option.id ?? 'missing-' + option.choice_id}
            title={title} disabled={option.id === null || option.available === false}>{name}</Choice>)}
        </SelectMenu>
      </label>}
      {visibleSlots.map(({ slot, options }) => {
        const defaultOption = slot.options.find(option => option.default && fits(option, choices) &&
          (option.name_source === 'game_exact' || (option.name_source === 'game_category' && option.text_key?.startsWith('Upgrades.'))))
        const defaultName = defaultOption?.label || (body === null ? '原厂' : '套件默认')
        return <label key={slot.part_type} className="appearance-field"><span data-tooltip={slot.label}>{slot.label}</span>
          <SelectMenu aria-label={slot.label} value={upgrades[slot.part_type] ?? 'default'} disabled={saving}
            onValueChange={raw => {
              const next = { ...upgrades }
              if (raw === 'default') delete next[slot.part_type]
              else next[slot.part_type] = Number(raw)
              configure(body, next)
            }}>
            <Choice value="default" title={defaultName}>{defaultName}</Choice>
            {menuOptions(options).map(({ option, name, title }) => <Choice key={option.id} value={option.id}
              title={title} disabled={option.available === false}>{name}</Choice>)}
          </SelectMenu>
        </label>
      })}
      {saveError && <span role="alert" className="appearance-note">{saveError}</span>}
    </div>
  </section>
}
