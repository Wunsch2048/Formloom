import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { CONTRIBUTOR_PLAQUES } from './splashQuotes'

interface ContributorPlaqueModalProps {
  open: boolean
  onClose: () => void
}

const EPIGRAPH = '很久不见，我想让你知道你曾经参与过的项目在你离开之后发生了什么。'

export function ContributorPlaqueModal({ open, onClose }: ContributorPlaqueModalProps) {
  const [flipped, setFlipped] = useState<Record<number, boolean>>({})
  const [quoteIdx, setQuoteIdx] = useState<Record<number, number>>({})

  useEffect(() => {
    if (!open) {
      setFlipped({})
      setQuoteIdx({})
      return
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="fl-hard-alert-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="在场记录 · 协作者铭牌"
      onClick={onClose}
    >
      <div className="fl-plaque-modal" onClick={(e) => e.stopPropagation()}>
        <header className="fl-plaque-head">
          <div className="fl-plaque-title-wrap">
            <span className="fl-plaque-kicker">
              <span className="fl-plaque-dot" aria-hidden="true" />
              FORMLOOM // 在场记录 · {CONTRIBUTOR_PLAQUES.length} 处工位
            </span>
            <h2 className="fl-plaque-title">协作者铭牌</h2>
          </div>
          <button
            type="button"
            className="fl-plaque-close"
            aria-label="关闭铭牌"
            onClick={onClose}
          >
            <svg viewBox="0 0 12 12" width="12" height="12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
              <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
            </svg>
          </button>
        </header>

        <p className="fl-plaque-epigraph">「{EPIGRAPH}」</p>

        <div className="fl-plaque-scroll">
          <div className="fl-plaque-grid">
            {CONTRIBUTOR_PLAQUES.map((item) => {
              const total = item.quotes.length
              const active = quoteIdx[item.index] ?? 0
              const isFlipped = Boolean(flipped[item.index])
              const multi = total > 1
              const num = String(item.index).padStart(2, '0')
              const toggleFlip = () => {
                setFlipped((prev) => ({ ...prev, [item.index]: !prev[item.index] }))
              }
              const nextQuote = (e: React.MouseEvent) => {
                e.stopPropagation()
                setQuoteIdx((prev) => ({
                  ...prev,
                  [item.index]: ((prev[item.index] ?? 0) + 1) % total,
                }))
              }
              return (
                <div
                  key={item.index}
                  className={'fl-flip-scene' + (isFlipped ? ' is-flipped' : '')}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isFlipped}
                  aria-label={`${item.author}，点击翻转查看原话`}
                  onClick={toggleFlip}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      toggleFlip()
                    }
                  }}
                >
                  <div className="fl-flip-inner">
                    {/* Front: Bench Nameplate */}
                    <div className="fl-flip-face fl-flip-front">
                      <div className="fl-plaque-card-top">
                        <span className="fl-plaque-num">#{num}</span>
                        <span className="fl-plaque-dot" aria-hidden="true" />
                      </div>
                      <div className="fl-flip-name">{item.author}</div>
                      <div className="fl-flip-cue">
                        <span>{multi ? `${total} 句原话` : '1 句原话'}</span>
                        <span>点击翻面 ↻</span>
                      </div>
                    </div>

                    {/* Back: Recorded Quotes */}
                    <div className="fl-flip-face fl-flip-back">
                      <div className="fl-plaque-card-top">
                        <span className="fl-plaque-num">#{num}</span>
                        {multi ? (
                          <button
                            type="button"
                            className="fl-plaque-pager is-btn"
                            onClick={nextQuote}
                            title="切换下一句原话"
                          >
                            {active + 1}/{total} · 下一句
                          </button>
                        ) : (
                          <span className="fl-plaque-pager">点击翻回</span>
                        )}
                      </div>
                      <blockquote className="fl-plaque-quote">
                        {item.quotes[active]}
                      </blockquote>
                      <div className="fl-plaque-author">—— {item.author}</div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        <footer className="fl-plaque-foot">
          <span className="fl-plaque-foot-hint">点击任意铭牌翻转阅读原话</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            关闭
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
