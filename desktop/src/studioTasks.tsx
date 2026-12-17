import { useEffect, useRef } from 'react'
import { api, ApiError } from './api'
import { useApp } from './store'
import { applyBackingColor } from './backingColor'
import { sideNames } from './Scene'
import type { Data, DeliveryItem, JobRef, Side } from './types'

const finishing = new Set<string>()

// The status shown in 03 and the decision to hand off to 05 must agree.
export function splitDeliveryState(context: Data | undefined, records: JobRef[]) {
  if (!context?.split) return { ready: true }
  const sections: string[] = Array.isArray(context.sections) ? context.sections : []
  const pending = sections.filter(section => !records.some(j =>
    j.row.studio?.section === section && j.row.status === 'complete'))
  for (const section of pending) {
    const state = records.find(j => j.row.studio?.section === section)?.row.status
    const failure = state === 'failed' ? '生成失败'
      : state === 'cancelled' || state === 'canceled' ? '已中止'
      : state === 'interrupted' ? '生成中断' : ''
    if (failure) {
      const label = section.startsWith('Glass_') ? '车窗'
        : section === 'Top' && context.primarySection !== 'Top' ? '共享顶部' : '车漆'
      return { ready: false, issue: label + failure }
    }
  }
  if (!sections.length || pending.some(s => !records.some(j => j.row.studio?.section === s))) {
    return { ready: false, issue: '缺少分区记录' }
  }
  return { ready: pending.length === 0 }
}

export async function refreshSplitDelivery(pid: string, side: Side, split: string,
  jobs: Record<string,string>, addItem: (item: DeliveryItem) => void) {
  const route='/projects/'+pid+'/vehicle-split/'+split
  const read=await api(route+'/readback',{jobs})
  if (!read.complete) throw Error('车窗分区尚未完整回读')
  const exported=await api(route+'/export',{jobs})
  const sections=Object.entries(exported.sections) as [string,Data][]
  const partials=await Promise.all(sections.map(([section]) => sections.length===1
    ? read : api(route+'/readback',{jobs:{[section]:jobs[section]}})))
  for (const [i,[section,data]] of sections.entries()) {
    const glass=section.startsWith('Glass_')
    const sharedTop=section==='Top' && (side==='left' || side==='right')
    addItem({
      id:pid+'-'+split+'-'+section,
      project:pid, side, kind:glass ? 'glass' : 'face',
      label:sideNames[side]+(glass ? ' · 车窗延伸' : sharedTop ? ' · 共享顶部' : ' · 车漆裁切'),
      layers:data.layers, source:{kind:'portrait_job',job:jobs[section]},
      preview:route+'/readbacks/'+partials[i].id+'/preview.png',
      download:exported.download_url, meta:{splitId:split,jobs,section,manifest:exported},
    })
  }
}

export function StudioTasks() {
  const app = useApp(),
    current = useRef(app)
  current.current = app
  useEffect(() => {
    if (!app.caps) return
    const jobs = app.jobs.filter(
      (j) =>
        j.kind === 'portrait' &&
        j.row.studio &&
        j.row.status === 'complete' &&
        !j.row.deliveryState,
    )
    for (const work of jobs) {
      const context = work.row.studio,
        pid = context.project,
        side = context.side as Side
      const key = context.split || work.id
      if (finishing.has(key)) continue
      const records = context.split
        ? app.jobs.filter((j) => j.row.studio?.split === context.split)
        : [work]
      if (!splitDeliveryState(context, records).ready) continue
      finishing.add(key)
      ;(async () => {
        const root = '/projects/' + pid,
          faceUrl = root + '/faces/' + side
        const result = await api(
          '/jobs/' + work.id + '/result?require_game_editable=true',
        )
        if (context.split) {
          const jobMap = Object.fromEntries(
            records.map((r) => [r.row.studio.section, r.id]),
          )
          await refreshSplitDelivery(pid,side,context.split,jobMap,current.current.addItem)
        } else {
          let project = await api(root)
          if (project.faces[side]?.accepted?.job !== work.id) {
            project = await api(faceUrl + '/adopt', {
              revision: project.revision,
              job_id: work.id,
            })
          }
          project = await applyBackingColor(project, side, context.shadowColor)
          if (current.current.project?.id === pid)
            current.current.setProject(project)
          const pf = await api(
              root + '/export-preflight?revision=' + project.revision,
            ),
            entry = pf.faces[side]
          const layers = Number(
            entry.editable_group_layers ??
              entry.current_adopted_layers ??
              result.layers,
          )
          if (!Number.isInteger(layers) || layers < 3)
            throw Error('正式交付缺少可编辑组实测层数')
          current.current.addItem({
            id: pid + '-' + side,
            kind: 'face',
            label: sideNames[side],
            project: pid,
            side,
            layers,
            source: { kind: 'project_face', project: pid, side },
            preview: '/jobs/' + work.id + '/replay/frames/final.png',
            meta: { job: work.id },
          })
        }
        for (const r of records)
          current.current.trackJob('portrait', {
            id: r.id,
            deliveryState: 'ready',
          })
        current.current.notify(sideNames[side] + '已通过回读并加入导出')
      })()
        .catch(async (e) => {
          if (
            e instanceof ApiError &&
            e.status === 409 &&
            current.current.project?.id === pid
          ) {
            const p = await api('/projects/' + pid).catch(() => null)
            if (p && current.current.project?.id === pid)
              current.current.setProject(p)
          }
          for (const r of records)
            current.current.trackJob('portrait', {
              id: r.id,
              deliveryState: 'review',
              deliveryIssue: String(e),
            })
          current.current.notify(
            '成品保留，交付待复核 · ' + (e.message || String(e)),
          )
        })
        .finally(() => finishing.delete(key))
    }
  }, [app.jobs, app.caps])
  return null
}
