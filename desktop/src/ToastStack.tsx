import './toastStack.css'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
} from 'react'
import { createPortal } from 'react-dom'
import {
  dismissToast,
  getToasts,
  setToastStackPaused,
  subscribeToasts,
  type ToastItem,
} from './toastBus'

const STACK_GAP_PX = 8
const STACK_PEEK_STEP_PX = 10
const STACK_SCALE_STEP = 0.045
const STACK_OPACITY_STEP = 0.16
const MAX_VISIBLE_COLLAPSED = 3
const FALLBACK_CARD_HEIGHT = 54
const CARD_BORDER_VERTICAL_PX = 2

export function ToastStack() {
  const [items, setItems] = useState<ToastItem[]>(() => getToasts())
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [busyActionIds, setBusyActionIds] = useState<Record<string, boolean>>(
    {},
  )

  const containerRef = useRef<HTMLDivElement | null>(null)
  const innerNodesRef = useRef<Map<string, HTMLDivElement>>(new Map())

  useEffect(() => {
    setItems(getToasts())
    return subscribeToasts(setItems)
  }, [])

  const activeItems = useMemo(
    () => items.filter((item) => !item.exiting),
    [items],
  )
  const activeCount = activeItems.length
  const expanded = (hovered || focused) && activeCount > 0

  // 同步通知总线暂停态；栈清空或组件卸载时确保释放暂停锁
  useEffect(() => {
    setToastStackPaused(expanded)
  }, [expanded])

  useEffect(() => {
    if (activeCount === 0) {
      setHovered(false)
      setFocused(false)
    }
  }, [activeCount])

  useEffect(() => {
    return () => {
      setToastStackPaused(false)
    }
  }, [])

  // 清理已移除条目的高度与按钮状态缓存
  useEffect(() => {
    const aliveIds = new Set(items.map((i) => i.id))
    setHeights((prev) => {
      let changed = false
      const next: Record<string, number> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (aliveIds.has(k)) {
          next[k] = v
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
    setBusyActionIds((prev) => {
      let changed = false
      const next: Record<string, boolean> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (aliveIds.has(k)) {
          next[k] = v
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [items])

  // 测量每张卡片内层自然高度，收起态压缩与展开态舒展互不干扰
  useLayoutEffect(() => {
    if (items.length === 0) return

    const measureAll = () => {
      const nextHeights: Record<string, number> = {}
      for (const item of items) {
        const node = innerNodesRef.current.get(item.id)
        if (!node) continue
        const measured = Math.ceil(node.offsetHeight) + CARD_BORDER_VERTICAL_PX
        if (measured > CARD_BORDER_VERTICAL_PX) {
          nextHeights[item.id] = measured
        }
      }
      setHeights((prev) => {
        let changed = false
        const merged = { ...prev }
        for (const [id, h] of Object.entries(nextHeights)) {
          if (merged[id] !== h) {
            merged[id] = h
            changed = true
          }
        }
        return changed ? merged : prev
      })
    }

    measureAll()

    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      measureAll()
    })
    for (const node of innerNodesRef.current.values()) {
      ro.observe(node)
    }
    return () => {
      ro.disconnect()
    }
  }, [items])

  const bindInnerRef = useCallback(
    (id: string) => (node: HTMLDivElement | null) => {
      if (node) {
        innerNodesRef.current.set(id, node)
      } else {
        innerNodesRef.current.delete(id)
      }
    },
    [],
  )

  const handleMouseEnter = useCallback(() => {
    setHovered(true)
  }, [])

  const handleMouseLeave = useCallback(() => {
    setHovered(false)
  }, [])

  const handleFocus = useCallback(() => {
    setFocused(true)
  }, [])

  const handleBlur = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget as Node | null
    if (
      !containerRef.current ||
      !nextTarget ||
      !containerRef.current.contains(nextTarget)
    ) {
      setFocused(false)
    }
  }, [])

  const handleActionClick = useCallback(async (item: ToastItem) => {
    if (!item.action) return
    setBusyActionIds((prev) => ({ ...prev, [item.id]: true }))
    try {
      await item.action.onClick()
    } finally {
      setBusyActionIds((prev) => {
        if (!prev[item.id]) return prev
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    }
  }, [])

  const handleDismissClick = useCallback((item: ToastItem) => {
    // 若用户主动关闭带撤销动作的提示条，立即确认到期回调，避免残留挂起任务
    dismissToast(item.id, { triggerExpire: Boolean(item.action) })
  }, [])

  // 计算每张卡片在收起态与展开态的精准几何位置
  const layout = useMemo(() => {
    const indexById = new Map<string, number>()
    const expandedOffsetById = new Map<string, number>()

    let activeIdx = 0
    let cumulativeExpandedHeight = 0
    let frontHeight = FALLBACK_CARD_HEIGHT

    for (const item of items) {
      const cardHeight = heights[item.id] ?? FALLBACK_CARD_HEIGHT
      if (!item.exiting) {
        if (activeIdx === 0) {
          frontHeight = cardHeight
        }
        indexById.set(item.id, activeIdx)
        expandedOffsetById.set(item.id, cumulativeExpandedHeight)
        cumulativeExpandedHeight += cardHeight + STACK_GAP_PX
        activeIdx += 1
      } else {
        // 退出中的卡片保留当前近似位置，不挤压其他活跃卡片槽位
        indexById.set(item.id, activeIdx)
        expandedOffsetById.set(item.id, cumulativeExpandedHeight)
      }
    }

    const totalExpandedHeight = Math.max(
      frontHeight,
      cumulativeExpandedHeight - (activeIdx > 0 ? STACK_GAP_PX : 0),
    )
    const visibleCollapsedLayers = Math.min(activeCount, MAX_VISIBLE_COLLAPSED)
    const collapsedPeekExtra =
      visibleCollapsedLayers > 1
        ? (visibleCollapsedLayers - 1) * STACK_PEEK_STEP_PX
        : 0
    const containerHeight = expanded
      ? totalExpandedHeight
      : frontHeight + collapsedPeekExtra

    return {
      indexById,
      expandedOffsetById,
      frontHeight,
      containerHeight,
    }
  }, [items, heights, activeCount, expanded])

  if (typeof document === 'undefined' || items.length === 0) {
    return null
  }

  return createPortal(
    <div
      ref={containerRef}
      className={`fl-toast-stack${expanded ? ' is-expanded' : ''}${
        activeCount > 1 ? ' is-multi' : ''
      }`}
      role="region"
      aria-label="通知"
      aria-live="polite"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      style={{ height: `${layout.containerHeight}px` }}
    >
      {activeCount >= 2 && (
        <div
          className={`fl-toast-stack-badge${expanded ? ' is-paused' : ''}`}
          aria-hidden="true"
        >
          <span className="fl-toast-stack-badge-dot" />
          <span className="fl-toast-stack-badge-text">
            {expanded ? `已暂停 · ${activeCount} 条` : `共 ${activeCount} 条`}
          </span>
        </div>
      )}

      {items.map((item) => {
        const stackIdx = layout.indexById.get(item.id) ?? 0
        const expandedOffset = layout.expandedOffsetById.get(item.id) ?? 0
        const naturalHeight = heights[item.id]
        const isFront = stackIdx === 0
        const isHiddenCollapsed = !expanded && stackIdx >= MAX_VISIBLE_COLLAPSED

        const collapsedY = -(
          Math.min(stackIdx, MAX_VISIBLE_COLLAPSED) * STACK_PEEK_STEP_PX
        )
        const collapsedScale = Math.max(
          0.84,
          1 - Math.min(stackIdx, MAX_VISIBLE_COLLAPSED) * STACK_SCALE_STEP,
        )
        const collapsedOpacity = isHiddenCollapsed
          ? 0
          : Math.max(0.4, 1 - stackIdx * STACK_OPACITY_STEP)

        const translateY = expanded ? -expandedOffset : collapsedY
        const scale = expanded ? 1 : collapsedScale
        const slotOpacity = expanded ? 1 : collapsedOpacity
        const zIndex = Math.max(1, 50 - stackIdx)
        const isBusy = Boolean(busyActionIds[item.id])

        const slotHeight =
          !expanded && !isFront
            ? `${layout.frontHeight}px`
            : naturalHeight
              ? `${naturalHeight}px`
              : undefined

        const slotStyle: CSSProperties = {
          transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
          opacity: slotOpacity,
          zIndex,
          height: slotHeight,
          pointerEvents:
            item.exiting || isHiddenCollapsed ? 'none' : 'auto',
        }

        const showProgressBar =
          item.showProgress &&
          Number.isFinite(item.durationMs) &&
          item.durationMs > 0 &&
          !item.exiting

        return (
          <div
            key={item.id}
            className={`fl-toast-slot${isFront ? ' is-front' : ' is-stacked'}${
              item.exiting ? ' is-exiting' : ''
            }`}
            aria-hidden={isHiddenCollapsed || undefined}
            style={slotStyle}
          >
            <div
              className={`fl-toast-card tone-${item.tone}${
                item.exiting ? ' is-exiting' : ''
              }${isFront ? ' is-front' : ' is-stacked'}`}
              role={item.tone === 'error' ? 'alert' : 'status'}
            >
              <span className="fl-toast-accent-bar" aria-hidden="true" />

              <div
                ref={bindInnerRef(item.id)}
                className="fl-toast-card-inner"
              >
                <div className="fl-toast-body">
                  <div className="fl-toast-text">{item.text}</div>
                  {item.detail && (
                    <div className="fl-toast-detail" title={item.detail}>
                      {item.detail}
                    </div>
                  )}
                </div>

                {item.action && (
                  <button
                    type="button"
                    className="fl-toast-action-btn"
                    disabled={isBusy}
                    onClick={() => void handleActionClick(item)}
                  >
                    {item.action.label}
                  </button>
                )}

                <button
                  type="button"
                  className="fl-toast-close-btn"
                  aria-label={item.action ? '关闭并确认' : '关闭通知'}
                  title={item.action ? '关闭并立即确认' : '关闭'}
                  onClick={() => handleDismissClick(item)}
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M2 2L8 8M8 2L2 8"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>

              {showProgressBar && (
                <div className="fl-toast-progress-track" aria-hidden="true">
                  <div
                    key={item.createdAt}
                    className="fl-toast-progress-bar"
                    style={
                      {
                        '--fl-toast-duration': `${item.durationMs}ms`,
                      } as CSSProperties
                    }
                  />
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>,
    document.body,
  )
}

export default ToastStack
