/**
 * Shared Shredder-inspired card-lift + sibling-parting drag-reorder physics hook.
 *
 * Calibrated directly against React Bits Micro "Shredder" mechanics (card reorder half only):
 *  - Pointer drag slack: 6px (protects clicks, double-click rename, context menus, flag sweeps)
 *  - Pointer follow: critically-damped analytical spring (omega = 30 dragging, omega = 16 settle)
 *  - Lift scale: 1 -> 1.022 (exp ease tau = 0.12s) + elevated depth shadow
 *  - Velocity tilt: clamp(vx * 0.014 + vy * 0.0045, -5.5, 5.5) deg (tau = 0.09s)
 *  - Sibling parting: 240Hz+ Euler substeps (STACK_K = 320, STACK_C = 22) with 8px hysteresis
 *  - Zero per-frame React re-renders: sibling transforms and floating card styles mutate via DOM refs.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

export type ShredderDropMode = 'above' | 'below' | 'inside'

export interface ShredderTreeItem {
  key: string
  isGroup: boolean
  isExpanded?: boolean
  canDrag?: boolean
  canDropInside?: boolean
  /** Ancestor keys from root down to parent (used to prevent dropping into self/descendants). */
  ancestorKeys?: string[]
}

export interface ShredderDragPreview {
  sourceKey: string
  dragKeys: string[]
  width: number
  height: number
  initialLeft: number
  initialTop: number
  count: number
}

export interface ShredderDropIntent {
  targetKey: string | null
  mode: ShredderDropMode
  /** Visual gap slot index in the visible list (for sibling parting & slot guide). */
  slotIndex: number
  /** True when dragging over an external root drop zone (e.g. 2D editor bottom drop bar). */
  toRoot?: boolean
}

export interface UseShredderReorderOptions {
  items: ShredderTreeItem[]
  rowHeight: number
  scrollContainerRef: React.RefObject<HTMLElement | null>
  /** Optional inner list container ref so top padding/border never shifts slot coordinates. */
  listContentRef?: React.RefObject<HTMLElement | null>
  /** Optional external root drop zone element (e.g. "松开以移到根层"). */
  rootDropRef?: React.RefObject<HTMLElement | null>
  /** When true, drag initiation is disabled (e.g. busy, inline rename, flag sweep). */
  disabled?: boolean
  /** Allow dropping onto center 36% of a group row to nest inside it. Default true. */
  allowNestIntoGroup?: boolean
  /** Return the full set of dragged keys (e.g. multi-selection) when starting a drag on `key`. */
  resolveDragKeys?: (key: string) => string[]
  /** Validate whether `dragKeys` can legally drop onto `targetKey` (`null` = root). */
  canDropOn?: (dragKeys: string[], targetKey: string | null, mode: ShredderDropMode) => boolean
  /** Called right when drag crosses the 6px slack threshold (good place to collapse expanded dragged group or close hover peek). */
  onDragActivate?: (sourceKey: string, dragKeys: string[]) => void
  /** Commit reorder after release. */
  onCommitDrop: (dragKeys: string[], targetKey: string | null, mode: ShredderDropMode) => void
  /** Called when drag ends (committed or cancelled). */
  onDragFinish?: (committed: boolean) => void
}

const START_SLACK_PX = 6
const HYSTERESIS_PX = 8
const FOLLOW_OMEGA_DRAG = 30
const FOLLOW_OMEGA_SETTLE = 16
const SCALE_TAU = 0.12
const TILT_TAU = 0.09
const STACK_K = 320
const STACK_C = 22
const MAX_SUBSTEP_DT = 1 / 240
const AUTO_SCROLL_EDGE = 36
const AUTO_SCROLL_SPEED = 420 // px/s

interface SpringScalar {
  pos: number
  vel: number
  target: number
}

function stepCriticallyDamped(pos: number, vel: number, target: number, omega: number, dt: number): [number, number] {
  const x0 = pos - target
  const exp = Math.exp(-omega * dt)
  const nextX = (x0 + (vel + omega * x0) * dt) * exp
  const nextV = (vel - (vel + omega * x0) * omega * dt) * exp
  return [target + nextX, nextV]
}

function isInteractiveTarget(el: EventTarget | null): boolean {
  if (!(el instanceof Element)) return false
  return Boolean(
    el.closest(
      'button, input, textarea, select, a, [contenteditable="true"], .fl-ed3d-layer-acts, .fl-bm-chev, .fl-bm-thumb-box, .ed-twisty, .ed-mini, .ed-group-thumb-btn',
    ),
  )
}

export function useShredderReorder(opts: UseShredderReorderOptions) {
  const optsRef = useRef(opts)
  optsRef.current = opts

  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dragPreview, setDragPreview] = useState<ShredderDragPreview | null>(null)
  const [dropIntent, setDropIntent] = useState<ShredderDropIntent | null>(null)

  const rowElsRef = useRef<Map<string, HTMLElement>>(new Map())
  const floatingElRef = useRef<HTMLDivElement | null>(null)
  const siblingSpringsRef = useRef<Map<string, SpringScalar>>(new Map())
  const lastDragEndAtRef = useRef<number>(0)

  const registerRowEl = useCallback((key: string, el: HTMLElement | null) => {
    if (el) {
      rowElsRef.current.set(key, el)
    } else {
      rowElsRef.current.delete(key)
    }
  }, [])

  // Mutable live drag session stored in ref to keep pointermove/rAF 100% allocation-free
  const sessionRef = useRef<{
    phase: 'pending' | 'dragging' | 'settling'
    pointerId: number
    sourceKey: string
    dragKeys: string[]
    dragKeySet: Set<string>
    startClientX: number
    startClientY: number
    grabOffsetX: number
    grabOffsetY: number
    cardLeft: number
    cardTop: number
    cardWidth: number
    cardHeight: number
    // Floating card kinematics
    fx: number
    fy: number
    fvx: number
    fvy: number
    targetX: number
    targetY: number
    scale: number
    tilt: number
    prevClientX: number
    prevClientY: number
    prevMoveTime: number
    instVx: number
    instVy: number
    lastClientX: number
    lastClientY: number
    // Hysteresis tracking
    sourceIndex: number
    currentSlot: number
    intent: ShredderDropIntent | null
    rafId: number | null
    lastFrameTime: number
    settleCommitPending: { dragKeys: string[]; targetKey: string | null; mode: ShredderDropMode } | null
  } | null>(null)

  const clearSiblingTransforms = useCallback(() => {
    siblingSpringsRef.current.clear()
    for (const el of rowElsRef.current.values()) {
      if (el.style.transform) el.style.transform = ''
    }
  }, [])

  const stopSession = useCallback(
    (committed: boolean) => {
      const s = sessionRef.current
      if (!s) return
      if (s.rafId !== null) cancelAnimationFrame(s.rafId)
      const wasActive = s.phase !== 'pending'
      sessionRef.current = null
      clearSiblingTransforms()
      if (wasActive) {
        lastDragEndAtRef.current = performance.now()
        setDraggingKey(null)
        setDragPreview(null)
        setDropIntent(null)
        document.body.classList.remove('fl-shredder-grabbing')
        optsRef.current.onDragFinish?.(committed)
      }
    },
    [clearSiblingTransforms],
  )

  const computeDropIntent = useCallback(
    (clientX: number, clientY: number): ShredderDropIntent | null => {
      const s = sessionRef.current
      if (!s) return null
      const { items, rowHeight, scrollContainerRef, listContentRef, rootDropRef, allowNestIntoGroup = true, canDropOn } = optsRef.current
      const scroller = scrollContainerRef.current
      if (!scroller || items.length === 0) return null

      // Check optional external root drop zone first
      const rootEl = rootDropRef?.current
      if (rootEl) {
        const rr = rootEl.getBoundingClientRect()
        if (clientX >= rr.left && clientX <= rr.right && clientY >= rr.top && clientY <= rr.bottom) {
          if (!canDropOn || canDropOn(s.dragKeys, null, 'inside')) {
            return { targetKey: null, mode: 'inside', slotIndex: items.length, toRoot: true }
          }
        }
      }

      const contentTop = listContentRef?.current
        ? listContentRef.current.getBoundingClientRect().top
        : scroller.getBoundingClientRect().top - scroller.scrollTop
      const localY = clientY - contentTop
      const srcIdx = items.findIndex((it) => it.key === s.sourceKey)
      if (srcIdx >= 0) s.sourceIndex = srcIdx

      // Determine row under pointer
      const rawRowIdx = Math.floor(localY / rowHeight)
      const clampedRowIdx = Math.max(0, Math.min(items.length - 1, rawRowIdx))
      const hoveredItem = items[clampedRowIdx]

      // 1) Check "drop inside group" on center 38% band of a valid group row
      if (
        allowNestIntoGroup &&
        hoveredItem &&
        hoveredItem.isGroup &&
        hoveredItem.canDropInside !== false &&
        !s.dragKeySet.has(hoveredItem.key) &&
        !(hoveredItem.ancestorKeys || []).some((ak) => s.dragKeySet.has(ak))
      ) {
        const rowTop = clampedRowIdx * rowHeight
        const frac = (localY - rowTop) / rowHeight
        if (frac >= 0.31 && frac <= 0.69) {
          if (!canDropOn || canDropOn(s.dragKeys, hoveredItem.key, 'inside')) {
            return {
              targetKey: hoveredItem.key,
              mode: 'inside',
              slotIndex: s.sourceIndex >= 0 ? s.sourceIndex : clampedRowIdx,
            }
          }
        }
      }

      // 2) Sibling / list slot calculation with Shredder 8px midpoint hysteresis
      let slot = s.currentSlot >= 0 ? s.currentSlot : Math.max(0, srcIdx)
      // Walk slot up/down only when crossing a neighbor midpoint by HYSTERESIS_PX
      const maxSlot = items.length - 1
      while (slot > 0) {
        const prevCenterY = (slot - 1) * rowHeight + rowHeight * 0.5
        if (localY < prevCenterY + (slot > srcIdx ? 0 : -HYSTERESIS_PX * 0.5)) {
          slot -= 1
        } else {
          break
        }
      }
      while (slot < maxSlot) {
        const nextCenterY = (slot + 1) * rowHeight + rowHeight * 0.5
        if (localY > nextCenterY - (slot < srcIdx ? 0 : -HYSTERESIS_PX * 0.5)) {
          slot += 1
        } else {
          break
        }
      }
      slot = Math.max(0, Math.min(maxSlot, slot))
      s.currentSlot = slot

      if (slot === srcIdx) {
        return { targetKey: hoveredItem?.key ?? null, mode: 'above', slotIndex: slot }
      }

      const targetItem = items[slot]
      if (!targetItem) return null
      // Prevent dropping onto self or own descendant
      if (s.dragKeySet.has(targetItem.key) || (targetItem.ancestorKeys || []).some((ak) => s.dragKeySet.has(ak))) {
        return { targetKey: null, mode: 'above', slotIndex: srcIdx }
      }

      // Visual list is top-to-bottom (higher z at top).
      // Moving upward (slot < srcIdx) -> place visually ABOVE targetItem; moving downward (slot > srcIdx) -> BELOW targetItem.
      const mode: ShredderDropMode = slot < srcIdx ? 'above' : 'below'
      if (canDropOn && !canDropOn(s.dragKeys, targetItem.key, mode)) {
        return { targetKey: null, mode: 'above', slotIndex: srcIdx }
      }
      return { targetKey: targetItem.key, mode, slotIndex: slot }
    },
    [],
  )

  const startLoop = useCallback(() => {
    const tick = (now: number) => {
      const s = sessionRef.current
      if (!s || s.phase === 'pending') return

      const rawDt = Math.min(0.05, Math.max(0.001, (now - s.lastFrameTime) / 1000))
      s.lastFrameTime = now

      const { items, rowHeight, scrollContainerRef } = optsRef.current
      const scroller = scrollContainerRef.current

      // Smooth edge auto-scroll during active drag
      if (s.phase === 'dragging' && scroller) {
        const sr = scroller.getBoundingClientRect()
        let scrollDelta = 0
        if (s.lastClientY < sr.top + AUTO_SCROLL_EDGE && scroller.scrollTop > 0) {
          const factor = 1 - Math.max(0, s.lastClientY - sr.top) / AUTO_SCROLL_EDGE
          scrollDelta = -AUTO_SCROLL_SPEED * factor * rawDt
        } else if (
          s.lastClientY > sr.bottom - AUTO_SCROLL_EDGE &&
          scroller.scrollTop < scroller.scrollHeight - scroller.clientHeight
        ) {
          const factor = 1 - Math.max(0, sr.bottom - s.lastClientY) / AUTO_SCROLL_EDGE
          scrollDelta = AUTO_SCROLL_SPEED * factor * rawDt
        }
        if (scrollDelta !== 0) {
          scroller.scrollTop += scrollDelta
          const nextIntent = computeDropIntent(s.lastClientX, s.lastClientY)
          const prev = s.intent
          if (
            nextIntent?.targetKey !== prev?.targetKey ||
            nextIntent?.mode !== prev?.mode ||
            nextIntent?.slotIndex !== prev?.slotIndex ||
            nextIntent?.toRoot !== prev?.toRoot
          ) {
            s.intent = nextIntent
            setDropIntent(nextIntent)
          }
        }
      }

      // 1) Floating card spring follow, lift scale & velocity tilt
      const omega = s.phase === 'settling' ? FOLLOW_OMEGA_SETTLE : FOLLOW_OMEGA_DRAG
      const [nx, nvx] = stepCriticallyDamped(s.fx, s.fvx, s.targetX, omega, rawDt)
      const [ny, nvy] = stepCriticallyDamped(s.fy, s.fvy, s.targetY, omega, rawDt)
      s.fx = nx
      s.fvx = nvx
      s.fy = ny
      s.fvy = nvy

      // Decay instantaneous pointer velocity smoothly when pointer rests
      const velDecay = Math.exp(-rawDt / 0.055)
      s.instVx *= velDecay
      s.instVy *= velDecay

      const targetScale = s.phase === 'settling' ? 1 : 1.022
      const scaleAlpha = 1 - Math.exp(-rawDt / SCALE_TAU)
      s.scale += (targetScale - s.scale) * scaleAlpha

      const rawTilt =
        s.phase === 'settling'
          ? 0
          : Math.max(-5.5, Math.min(5.5, s.instVx * 0.014 + s.instVy * 0.0045))
      const tiltAlpha = 1 - Math.exp(-rawDt / TILT_TAU)
      s.tilt += (rawTilt - s.tilt) * tiltAlpha

      const floatEl = floatingElRef.current
      if (floatEl) {
        floatEl.style.transform = `translate3d(${s.fx.toFixed(2)}px, ${s.fy.toFixed(2)}px, 0) scale(${s.scale.toFixed(4)}) rotate(${s.tilt.toFixed(2)}deg)`
      }

      // 2) Sibling parting springs (>=240Hz Euler substeps with STACK_K=320, STACK_C=22)
      const srcIdx = items.findIndex((it) => it.key === s.sourceKey)
      const activeSlot =
        s.intent && s.intent.mode !== 'inside' && !s.intent.toRoot ? s.intent.slotIndex : srcIdx
      const substeps = Math.max(1, Math.ceil(rawDt / MAX_SUBSTEP_DT))
      const subDt = rawDt / substeps

      let anySiblingMoving = false
      for (let i = 0; i < items.length; i++) {
        const it = items[i]
        const el = rowElsRef.current.get(it.key)
        if (!el) continue
        if (s.dragKeySet.has(it.key)) {
          if (el.style.transform) el.style.transform = ''
          continue
        }
        let targetY = 0
        if (srcIdx >= 0 && activeSlot >= 0 && activeSlot !== srcIdx) {
          if (activeSlot < srcIdx && i >= activeSlot && i < srcIdx) {
            // Dragged item moved UP -> rows in [activeSlot, srcIdx-1] part DOWN by 1 row
            targetY = rowHeight
          } else if (activeSlot > srcIdx && i > srcIdx && i <= activeSlot) {
            // Dragged item moved DOWN -> rows in [srcIdx+1, activeSlot] part UP by 1 row
            targetY = -rowHeight
          }
        }
        let sp = siblingSpringsRef.current.get(it.key)
        if (!sp) {
          if (targetY === 0) continue
          sp = { pos: 0, vel: 0, target: targetY }
          siblingSpringsRef.current.set(it.key, sp)
        }
        sp.target = targetY
        for (let k = 0; k < substeps; k++) {
          const acc = -STACK_K * (sp.pos - sp.target) - STACK_C * sp.vel
          sp.vel += acc * subDt
          sp.pos += sp.vel * subDt
        }
        if (Math.abs(sp.pos - sp.target) < 0.08 && Math.abs(sp.vel) < 0.5) {
          sp.pos = sp.target
          sp.vel = 0
        } else {
          anySiblingMoving = true
        }
        el.style.transform = sp.pos === 0 ? '' : `translate3d(0, ${sp.pos.toFixed(2)}px, 0)`
      }

      // 3) Check settle completion
      if (s.phase === 'settling') {
        const dist = Math.hypot(s.fx - s.targetX, s.fy - s.targetY)
        const settled = dist < 0.9 && Math.abs(s.tilt) < 0.15 && Math.abs(s.scale - 1) < 0.004 && !anySiblingMoving
        if (settled || now - s.prevMoveTime > 260) {
          const pendingCommit = s.settleCommitPending
          stopSession(Boolean(pendingCommit))
          if (pendingCommit) {
            optsRef.current.onCommitDrop(pendingCommit.dragKeys, pendingCommit.targetKey, pendingCommit.mode)
          }
          return
        }
      }

      s.rafId = requestAnimationFrame(tick)
    }

    const s = sessionRef.current
    if (s && s.rafId === null) {
      s.lastFrameTime = performance.now()
      s.rafId = requestAnimationFrame(tick)
    }
  }, [computeDropIntent, stopSession])

  // Global pointer & Escape listeners while a session exists
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const s = sessionRef.current
      if (!s || e.pointerId !== s.pointerId || s.phase === 'settling') return

      s.lastClientX = e.clientX
      s.lastClientY = e.clientY

      if (s.phase === 'pending') {
        const dist = Math.hypot(e.clientX - s.startClientX, e.clientY - s.startClientY)
        if (dist < START_SLACK_PX) return

        // Crossed 6px slack: lift the card!
        s.phase = 'dragging'
        s.prevClientX = e.clientX
        s.prevClientY = e.clientY
        s.prevMoveTime = performance.now()
        document.body.classList.add('fl-shredder-grabbing')
        optsRef.current.onDragActivate?.(s.sourceKey, s.dragKeys)

        setDraggingKey(s.sourceKey)
        setDragPreview({
          sourceKey: s.sourceKey,
          dragKeys: s.dragKeys,
          width: s.cardWidth,
          height: s.cardHeight,
          initialLeft: s.cardLeft,
          initialTop: s.cardTop,
          count: s.dragKeys.length,
        })

        const initialIntent = computeDropIntent(e.clientX, e.clientY)
        s.intent = initialIntent
        setDropIntent(initialIntent)
        startLoop()
      }

      const now = performance.now()
      const dt = Math.max(0.004, (now - s.prevMoveTime) / 1000)
      s.instVx = (e.clientX - s.prevClientX) / dt
      s.instVy = (e.clientY - s.prevClientY) / dt
      s.prevClientX = e.clientX
      s.prevClientY = e.clientY
      s.prevMoveTime = now

      // Horizontal rubber-band (keeps wrist micro-tilt alive without throwing row outside pane)
      const dx = (e.clientX - s.startClientX) * 0.28
      const clampedDx = Math.max(-18, Math.min(18, dx))
      s.targetX = clampedDx
      s.targetY = e.clientY - s.startClientY

      const nextIntent = computeDropIntent(e.clientX, e.clientY)
      const prev = s.intent
      if (
        nextIntent?.targetKey !== prev?.targetKey ||
        nextIntent?.mode !== prev?.mode ||
        nextIntent?.slotIndex !== prev?.slotIndex ||
        nextIntent?.toRoot !== prev?.toRoot
      ) {
        s.intent = nextIntent
        setDropIntent(nextIntent)
      }
    }

    const onPointerUp = (e: PointerEvent) => {
      const s = sessionRef.current
      if (!s || e.pointerId !== s.pointerId) return
      if (s.phase === 'pending') {
        sessionRef.current = null
        return
      }
      if (s.phase === 'settling') return

      const intent = s.intent
      const { items, rowHeight, scrollContainerRef, listContentRef } = optsRef.current
      const srcIdx = items.findIndex((it) => it.key === s.sourceKey)
      const shouldCommit =
        !!intent &&
        (intent.toRoot ||
          intent.mode === 'inside' ||
          (intent.targetKey !== null && intent.slotIndex !== srcIdx))

      // Compute exact settle target Y for the floating card to glide smoothly into the parted slot
      s.phase = 'settling'
      s.prevMoveTime = performance.now()
      s.targetX = 0
      const scroller = scrollContainerRef.current
      if (shouldCommit && intent && scroller && !intent.toRoot) {
        const contentTop = listContentRef?.current
          ? listContentRef.current.getBoundingClientRect().top
          : scroller.getBoundingClientRect().top - scroller.scrollTop
        const targetScreenTop = contentTop + intent.slotIndex * rowHeight
        s.targetY = targetScreenTop - s.cardTop
      } else {
        s.targetY = 0
      }

      if (shouldCommit && intent) {
        s.settleCommitPending = {
          dragKeys: s.dragKeys,
          targetKey: intent.toRoot ? null : intent.targetKey,
          mode: intent.toRoot ? 'inside' : intent.mode,
        }
      } else {
        s.settleCommitPending = null
      }
    }

    const onCancel = (e: Event) => {
      const s = sessionRef.current
      if (!s || s.phase === 'settling') return
      if ('pointerId' in e && (e as PointerEvent).pointerId !== s.pointerId) return
      stopSession(false)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && sessionRef.current) {
        e.preventDefault()
        stopSession(false)
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [computeDropIntent, startLoop, stopSession])

  useEffect(() => {
    return () => stopSession(false)
  }, [stopSession])

  const handleRowPointerDown = useCallback((key: string, e: ReactPointerEvent<HTMLElement>) => {
    if (sessionRef.current?.phase === 'settling') {
      const pending = sessionRef.current.settleCommitPending
      stopSession(Boolean(pending))
      if (pending) {
        optsRef.current.onCommitDrop(pending.dragKeys, pending.targetKey, pending.mode)
      }
    }
    const { items, disabled, resolveDragKeys } = optsRef.current
    if (disabled || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
    if (isInteractiveTarget(e.target)) return
    const item = items.find((it) => it.key === key)
    if (!item || item.canDrag === false) return

    const rowEl = rowElsRef.current.get(key) || e.currentTarget
    const rect = rowEl.getBoundingClientRect()
    const dragKeys = resolveDragKeys ? resolveDragKeys(key) : [key]
    if (!dragKeys.length) return

    const srcIdx = items.findIndex((it) => it.key === key)
    sessionRef.current = {
      phase: 'pending',
      pointerId: e.pointerId,
      sourceKey: key,
      dragKeys,
      dragKeySet: new Set(dragKeys),
      startClientX: e.clientX,
      startClientY: e.clientY,
      grabOffsetX: e.clientX - rect.left,
      grabOffsetY: e.clientY - rect.top,
      cardLeft: rect.left,
      cardTop: rect.top,
      cardWidth: rect.width,
      cardHeight: rect.height,
      fx: 0,
      fy: 0,
      fvx: 0,
      fvy: 0,
      targetX: 0,
      targetY: 0,
      scale: 1,
      tilt: 0,
      prevClientX: e.clientX,
      prevClientY: e.clientY,
      prevMoveTime: performance.now(),
      instVx: 0,
      instVy: 0,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      sourceIndex: srcIdx,
      currentSlot: srcIdx,
      intent: null,
      rafId: null,
      lastFrameTime: performance.now(),
      settleCommitPending: null,
    }
  }, [stopSession])

  const recentlyDragged = useCallback(() => performance.now() - lastDragEndAtRef.current < 180, [])

  return {
    draggingKey,
    dragPreview,
    dropIntent,
    floatingElRef,
    registerRowEl,
    handleRowPointerDown,
    recentlyDragged,
    cancelDrag: () => stopSession(false),
  }
}
