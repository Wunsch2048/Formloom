import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, bytes } from './api'
import { useArtImage } from './artTools'
import { Choice, SelectMenu } from './controls'
import { EXPORT_FORMAT_LABELS, saveFormattedBundle, useExportFormat } from './exportFormat'
import { useModalFocus } from './useModalFocus'
import { useApp } from './store'

type Item = {
  id: string
  label: string
  editor_revision: number
  layers: number
  completed_at: number
  download_url: string
  preview_url: string
}
type Page = { items: Item[]; next_offset: number | null }
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function MarkHistory({ close }: { close: () => void }) {
  const { addItem, project } = useApp()
  const [exportFormat, setExportFormat] = useExportFormat()
  const dialog = useRef<HTMLElement>(null)
  const [data, setData] = useState<Page | null>(null)
  const [selected, select] = useState<Item | null>(null)
  const [offsets, setOffsets] = useState([0])
  const offset = offsets[offsets.length - 1]
  const [refresh, reload] = useState(0)
  const [saving, setSaving] = useState('')
  const [confirmDelete, setConfirmDelete] = useState('')
  const [notice, setNotice] = useState('')
  const [issue, setIssue] = useState('')
  const preview = useArtImage(selected?.preview_url)
  useModalFocus(dialog, true, () => { if (!saving) close() })

  useEffect(() => {
    let active = true
    setIssue('')
    setNotice('')
    setConfirmDelete('')
    setData(null)
    select(null)
    void api<Page>('/module-c/deliveries?offset=' + offset).then(page => {
      if (active) setData(page)
    }).catch(error => { if (active) setIssue(message(error)) })
    return () => { active = false }
  }, [offset, refresh])

  async function removeItem(item: Item) {
    if (saving) return
    if (confirmDelete !== item.id) {
      setConfirmDelete(item.id)
      return
    }
    setSaving('del:' + item.id)
    setConfirmDelete('')
    setIssue('')
    setNotice('')
    try {
      await api('/module-c/jobs/' + encodeURIComponent(item.id) + '/delete', {})
      setData(prev => prev ? { ...prev, items: prev.items.filter(x => x.id !== item.id) } : prev)
      if (selected?.id === item.id) select(null)
      setNotice('已删除记录「' + item.label + '」')
    } catch (error) {
      setIssue(message(error))
    } finally { setSaving('') }
  }

  async function download(item: Item) {
    if (saving) return
    setSaving(item.id)
    setIssue('')
    setNotice('')
    try {
      const base = 'Formloom-' + item.id.slice(0, 8) + (item.editor_revision ? '-r' + item.editor_revision : '')
      const saved = await saveFormattedBundle(base, await bytes(item.download_url), exportFormat, true)
      if (saved.path) setNotice('已导出 ' + saved.filename)
    } catch (error) {
      setIssue(message(error))
    } finally { setSaving('') }
  }

  function addToDelivery(item: Item) {
    addItem({
      id: 'mark-' + item.id, kind: 'mark', label: item.label, project: project?.id,
      layers: item.layers, source: { kind: 'module_c', job: item.id },
      preview: item.preview_url, download: item.download_url, meta: { version: item.editor_revision },
    }, true)
    setIssue('')
    setNotice('已加入本次导出')
  }

  return createPortal(
    <div className="fl-photo-shade" onClick={() => { if (!saving) close() }}>
      <section ref={dialog} className="panel fl-photo-dialog fl-mark-history" role="dialog"
        aria-label="最近生成记录" aria-modal="true" tabIndex={-1} onClick={event => event.stopPropagation()}>
        <header className="fl-photo-head">
          <div style={{ display: 'grid', gap: 2 }}>
            <h2>最近生成记录</h2>
            <span className="section-meta">车标字标的本地生成历史；需长期备份或写入游戏的成品请统一在「贴图库」管理</span>
          </div>
          <div className="fl-photo-actions-right">
            <SelectMenu aria-label="导出文件格式" value={exportFormat} disabled={!!saving} onValueChange={setExportFormat}>
              <Choice value="json">{EXPORT_FORMAT_LABELS.json.menu}</Choice>
              <Choice value="fp_json">{EXPORT_FORMAT_LABELS.fp_json.menu}</Choice>
              <Choice value="svg">{EXPORT_FORMAT_LABELS.svg.menu}</Choice>
              <Choice value="zip">{EXPORT_FORMAT_LABELS.zip.menu}</Choice>
            </SelectMenu>
            <button type="button" className="btn-secondary" disabled={!!saving} onClick={close}>关闭</button>
          </div>
        </header>
        <div className="fl-mark-history-list">
          {data?.items.map(item => (
            <div className="fl-mark-history-row" key={item.id}>
              <div className="fl-mark-history-name">
                <strong>{item.label}</strong><small className="section-meta">{date.format(item.completed_at * 1000)} · #{item.id.slice(0,8)}</small>
              </div>
              <span className="dot-num">{item.layers} 层</span>
              <button type="button" className="btn-secondary" aria-pressed={selected?.id === item.id}
                aria-label={'预览 ' + item.label} onClick={() => select(selected?.id === item.id ? null : item)}>预览</button>
              <button type="button" className="btn-primary" disabled={!!saving}
                aria-label={'导出 ' + item.label} onClick={() => void download(item)}>
                {saving === item.id ? '导出中…' : '导出 ' + EXPORT_FORMAT_LABELS[exportFormat].short}
              </button>
              <button
                type="button"
                className={'btn-secondary' + (confirmDelete === item.id ? ' fl-btn-danger' : ' fl-menu-danger')}
                disabled={!!saving}
                aria-label={'删除 ' + item.label}
                onBlur={() => { if (confirmDelete === item.id) setConfirmDelete('') }}
                onClick={() => void removeItem(item)}
              >
                {saving === 'del:' + item.id ? '删除中…' : confirmDelete === item.id ? '确认删除' : '删除'}
              </button>
            </div>
          ))}
          {data?.items.length === 0 && <p className="section-meta">暂无本地生成记录</p>}
          {!data && !issue && <p role="status">正在读取本机成品…</p>}
          {selected && <div className="fl-mark-history-preview">
            {preview ? <img src={preview} alt={'成品预览 ' + selected.label} /> : <span>暂无预览</span>}
            <button type="button" className="btn-secondary" disabled={!!saving}
              onClick={() => addToDelivery(selected)}>加入本次导出</button>
          </div>}
        </div>
        <footer className="fl-photo-actions">
          <button type="button" className="btn-secondary" disabled={!!saving} onClick={() => { setOffsets([0]); reload(value => value + 1) }}>刷新</button>
          <span aria-live="polite">{issue || notice}</span>
          <div className="fl-photo-actions-right">
            <button type="button" className="btn-secondary" disabled={!offset || !!saving}
              onClick={() => setOffsets(all => all.slice(0, -1))}>上页</button>
            <button type="button" className="btn-secondary" disabled={data?.next_offset == null || !!saving}
              onClick={() => { if (data?.next_offset != null) setOffsets(all => [...all, data.next_offset!]) }}>下页</button>
          </div>
        </footer>
      </section>
    </div>, document.body,
  )
}
