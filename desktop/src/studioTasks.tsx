import { useEffect, useMemo, useRef } from 'react'
import { api, ApiError } from './api'
import { jobState, useApp } from './store'
import { applyBackingColor } from './backingColor'
import { StepTrack, type StepNode, type StepStatus } from './StepTrack'
import { describeMarkStage } from './useMarkPlayback'
import { sideNames, type Data, type DeliveryItem, type JobRef, type Side } from './types'

const DONE_STATUSES = new Set(['complete', 'completed', 'succeeded', 'finished', 'done'])
const ERROR_STATUSES = new Set([
  'failed',
  'cancelled',
  'canceled',
  'interrupted',
  'unreachable',
  'stopping',
  'cancelling',
])
const QUEUED_STATUSES = new Set(['queued', 'waiting', 'pending'])
const PREPARE_STATUSES = new Set(['starting', 'preparing'])
const PACKAGE_STATUSES = new Set(['packaging', 'exporting', 'saving', 'verifying'])

const PREPARE_STAGES = new Set([
  'prepare',
  'cuda_prepare',
  'vulkan_prepare',
  'compact_probe',
  'init',
  'initializing',
  'loading',
  'setup',
  'crop',
  'split_prepare',
])
const GENERATE_STAGES = new Set([
  'generate',
  'cpu_cover',
  'arbitrate',
  'cuda_optimize',
  'vulkan_optimize',
  'recovery',
  'search',
  'optimize',
  'fitting',
  'render',
  'tail_hardening',
  'running',
])
const PACKAGE_STAGES = new Set([
  'package',
  'pack',
  'pack_polish',
  'verify',
  'export',
  'finalize',
  'writing',
])

const JOB_STEP_SPECS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'queue', label: '排队' },
  { id: 'prepare', label: '准备' },
  { id: 'generate', label: '拟合生成' },
  { id: 'deliver', label: '落盘成品' },
]

function inferErrorStepIndex(job: JobRef, st: string, stage: string): number {
  const row = job.row
  if (row.deliveryState === 'review' || PACKAGE_STAGES.has(stage) || PACKAGE_STATUSES.has(st)) {
    return 3
  }
  if (
    GENERATE_STAGES.has(stage) ||
    (typeof row.progress?.step === 'number' && row.progress.step > 0) ||
    Boolean(row.result)
  ) {
    return 2
  }
  if (PREPARE_STAGES.has(stage) || PREPARE_STATUSES.has(st)) {
    return 1
  }
  if (stage === 'queued') {
    return 0
  }
  const hasStarted = Boolean(row.started || row.started_at || row.running_since)
  if ((st === 'cancelled' || st === 'canceled') && !hasStarted) {
    return 0
  }
  if (hasStarted || st === 'stopping' || st === 'cancelling') {
    return 2
  }
  return st === 'failed' || st === 'interrupted' || st === 'unreachable' ? 1 : 0
}

function errorDetailText(job: JobRef, st: string): string {
  if (job.row.pollIssue) return String(job.row.pollIssue)
  if (job.row.deliveryState === 'review') return '成品待复核'
  if (st === 'stopping' || st === 'cancelling') return '正在中止'
  if (st === 'cancelled' || st === 'canceled') return '已中止'
  if (st === 'interrupted') return '任务中断'
  if (st === 'unreachable') return '状态失联'
  return '任务失败'
}

export function buildJobStepNodes(job: JobRef): StepNode[] {
  const row = job.row
  const st = jobState(row).toLowerCase()
  const rawStage = String(row.progress?.stage ?? row.stage ?? row.phase ?? '').toLowerCase()

  // 1. Completed tasks (with portrait studio auto-adopt handoff awareness)
  if (DONE_STATUSES.has(st)) {
    if (job.kind === 'portrait' && row.deliveryState === 'review') {
      return JOB_STEP_SPECS.map((spec, idx) => ({
        ...spec,
        status: (idx < 3 ? 'done' : 'error') as StepStatus,
        detail: idx === 3 ? '成品待复核' : undefined,
      }))
    }
    if (job.kind === 'portrait' && row.studio && !row.deliveryState) {
      return JOB_STEP_SPECS.map((spec, idx) => ({
        ...spec,
        status: (idx < 3 ? 'done' : 'active') as StepStatus,
        detail: idx === 3 ? (row.studio.split ? '等待分区汇总入库' : '正在采纳并入库') : undefined,
      }))
    }
    return JOB_STEP_SPECS.map((spec) => ({
      ...spec,
      status: 'done' as StepStatus,
    }))
  }

  // 2. Failed / cancelled / interrupted / unreachable tasks
  if (ERROR_STATUSES.has(st)) {
    const errIdx = inferErrorStepIndex(job, st, rawStage)
    const errDetail = errorDetailText(job, st)
    return JOB_STEP_SPECS.map((spec, idx) => ({
      ...spec,
      status: (idx < errIdx ? 'done' : idx === errIdx ? 'error' : 'pending') as StepStatus,
      detail: idx === errIdx ? errDetail : undefined,
    }))
  }

  // 3. Active / queued / paused tasks
  let activeIdx = 0
  if (QUEUED_STATUSES.has(st) || rawStage === 'queued') {
    activeIdx = 0
  } else if (PACKAGE_STATUSES.has(st) || PACKAGE_STAGES.has(rawStage)) {
    activeIdx = 3
  } else if (PREPARE_STATUSES.has(st) || PREPARE_STAGES.has(rawStage)) {
    activeIdx = 1
  } else if (
    st === 'running' ||
    st === 'processing' ||
    st === 'generating' ||
    st === 'paused' ||
    GENERATE_STAGES.has(rawStage)
  ) {
    activeIdx = 2
  }

  const activeDetail =
    job.kind === 'mark' && rawStage
      ? describeMarkStage(rawStage, st, row.progress?.route)
      : activeIdx === 0
        ? '排队等待中'
        : activeIdx === 1
          ? '准备素材与环境'
          : activeIdx === 2
            ? row.studio?.split
              ? '车壳分区拟合中'
              : '正在迭代拟合'
            : '正在打包写入成品'

  return JOB_STEP_SPECS.map((spec, idx) => ({
    ...spec,
    status: (idx < activeIdx ? 'done' : idx === activeIdx ? 'active' : 'pending') as StepStatus,
    detail: idx === activeIdx ? activeDetail : undefined,
  }))
}

export function JobStepTrack({ job, className }: { job: JobRef; className?: string }) {
  const steps = useMemo(() => buildJobStepNodes(job), [job])
  return (
    <StepTrack
      compact
      steps={steps}
      className={className ? `fl-job-step-track ${className}` : 'fl-job-step-track'}
    />
  )
}

const finishing = new Set<string>()
const projectWriteQueues = new Map<string, Promise<unknown>>()

function enqueueProjectWrite<T>(pid: string, fn: () => Promise<T>): Promise<T> {
  const prev = projectWriteQueues.get(pid) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  const tail = next.catch(() => {})
  projectWriteQueues.set(pid, tail)
  void tail.finally(() => {
    if (projectWriteQueues.get(pid) === tail) projectWriteQueues.delete(pid)
  })
  return next
}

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
          const { project, layers } = await enqueueProjectWrite(pid, async () => {
            let adopted: Data | null = null
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const latest = await api(root)
                let nextProject: Data
                if (latest.faces[side]?.accepted?.job !== work.id) {
                  if (current.current.isActiveProject(pid)) {
                    const res = await current.current.mutateProject(
                      faceUrl + '/adopt',
                      { job_id: work.id },
                    )
                    nextProject = res?.project?.faces
                      ? res.project
                      : res?.faces && res?.id
                        ? res
                        : await api(root)
                  } else {
                    nextProject = await api(faceUrl + '/adopt', {
                      revision: latest.revision,
                      job_id: work.id,
                    })
                  }
                } else {
                  nextProject = latest
                }
                nextProject = await applyBackingColor(nextProject, side, context.shadowColor)
                adopted = nextProject
                if (current.current.isActiveProject(pid))
                  current.current.setProject(nextProject)
                break
              } catch (err) {
                if (err instanceof ApiError && err.status === 409 && attempt < 2) {
                  const fresh = await api(root).catch(() => null)
                  if (fresh && current.current.isActiveProject(pid))
                    current.current.setProject(fresh)
                  continue
                }
                throw err
              }
            }
            if (!adopted) throw Error('未能读回最新工程状态')
            const pf = await api(
              root + '/export-preflight?revision=' + adopted.revision,
            )
            const entry = pf.faces[side]
            const count = Number(
              entry.editable_group_layers ??
                entry.current_adopted_layers ??
                result.layers,
            )
            if (!Number.isInteger(count) || count < 3)
              throw Error('导出成品缺少有效的图层数')
            return { project: adopted, layers: count }
          })
          void project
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
        current.current.notify(sideNames[side] + '成品检查通过，已加入导出')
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
            '成品已保留，建议检查预览 · ' + (e.message || String(e)),
          )
        })
        .finally(() => finishing.delete(key))
    }
  }, [app.jobs, app.caps])
  return null
}
