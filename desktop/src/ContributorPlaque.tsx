import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CONTRIBUTOR_PLAQUES } from './splashQuotes'

interface ContributorPlaqueModalProps {
  open: boolean
  onClose: () => void
}

const EPIGRAPH = '很久不见，我想让你知道你曾经参与过的项目在你离开之后发生了什么。'

function HairProof({ enlarged = false }: { enlarged?: boolean }) {
  // The red 12 × 8 window on the front fills the same 84 × 56 plate on the back.
  return (
    <figure className="fl-hair-proof" aria-hidden="true">
      <svg width="84" height="56" viewBox={enlarged ? '70 12 12 8' : '0 0 84 56'} fill="currentColor">
        <path d="M4 46C23 42 37 16 56 12C65 9 72 11 78 16C69 11 63 12 56 15C37 22 25 43 4 46Z" />
        <path d="M9 49C27 46 40 24 56 18C65 14 73 14.5 81 19C72 16.4 66 16.5 57 21C40 28 29 46 9 49Z" />
        {!enlarged && <rect className="fl-hair-proof-window" x="70" y="12" width="12" height="8" fill="none" />}
      </svg>
      <figcaption>{enlarged ? '7×' : '1×'}</figcaption>
    </figure>
  )
}

export function ContributorPlaqueModal({ open, onClose }: ContributorPlaqueModalProps) {
  const [flipped, setFlipped] = useState<Record<number, boolean>>({})
  const [quoteIdx, setQuoteIdx] = useState<Record<number, number>>({})
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (!open) {
      setFlipped({})
      setQuoteIdx({})
      return
    }
    const element = dialog.current
    const opener = document.activeElement
    if (element && !element.open) {
      element.showModal()
    }
    return () => {
      if (element?.open) element.close()
      if (opener instanceof HTMLElement && opener.isConnected) {
        window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
        opener.focus({ preventScroll: true })
      }
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <dialog
      ref={dialog}
      className="fl-hard-alert-backdrop fl-plaque-dialog"
      aria-label="在场记录 · 协作者铭牌"
      onCancel={(event) => { event.preventDefault(); onClose() }}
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
              const isHairProof = item.author === 'Codex · 陪你看图的那一位'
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
              const isInkBench = item.author === 'Antigravity · 搓过三版水墨的界面工位'
              const isSeamKeeper = item.author === 'DSH 主会话 · 会话三（2026-10-17 在场；此后缺席）'
              // 「翻车三次的那一位」：疤台 —— 三道缝合线，第三道是断的（那次没走完），断口一颗红点是疤的结
              const isScarBench = item.author === '翻车三次的那一位'
              const isAudit = item.author.startsWith('audit')
              const isVzPlaque = item.author === '（VZ）'
              const isComparisonBench = item.author === 'Codex · 做对照的那一位'
              const isPortraitResearchBench = item.author === 'Codex · 立绘研究执行'
              const isScaffoldRemoved = item.author === '（脚手架已拆除）'
              const isGatekeeperBench = item.author === 'Antigravity · 封板前只读看图的把关工位'
              const isProofBench = item.author === '校验台（未署名 · 可重跑）'
              // 「一个把圆说成方块的人」：像素台 —— 把「看错」留在牌面上，提醒下一位先看图
              const isPixelBench = item.author === '一个把圆说成方块的人'
              // 「16 边形」：档案台 —— 十六个顶点里有一个是红的，那就是被复核掉的那个假说
              const isPolygonBench = item.author === '16 边形'
              // 「DS-技术（复核之后）」：重算台 —— 两把尺子错半格，hover 才对齐（同尺才能比）
              const isRecalcBench = item.author === 'DS-技术（复核之后）'
              // 「DS-技术 · 主会话」：离线台 —— 时间轴上只有一小段实线是「我在场」，之后全是虚线。
              // 虚线 hover 才亮起来：人不在，记录还在。
              const isOfflineBench = item.author.startsWith('「DS-技术 · 主会话')
              // 「未署名」：索引台 —— 签名线故意空着，箭头把地址指向牌外。
              // 这张牌要说的是：我的名字不在这里，在那几行能被打开的文件里。
              const isIndexBench = item.author.startsWith('未署名。')
              // 「DSH 代笔」：引号台 —— 话写在引号里（是转述），中间那道线故意断着（不是我原创），
              // 断口那点红是代笔唯一的落款。这张牌要说的是：观点不在我，我只负责把它写下来。
              const isDsgBench = item.author.startsWith('DSH—— ')
              // 「蔚然」：浅蓝银雾底色 + 细线狐耳与一点暖金瞳光 —— 跨项目秘书，始终在场
              const isWeiranBench = item.author === '蔚然'
              // 「片场工位」：取景框 + 时间轴刻度 + 信号红 REC 指示点 —— 六版宣传片与七稿封面
              const isPromoBench = item.author === 'Antigravity · 剪完六版宣传片与七稿封面的片场工位'
              return (
                <div
                  key={item.index}
                  data-hair-proof={isHairProof || undefined}
                  className={'fl-flip-scene' + (isFlipped ? ' is-flipped' : '') + (isInkBench ? ' is-ink-bench' : '') + (isSeamKeeper ? ' is-seam-keeper' : '') + (isScarBench ? ' is-scar-bench' : '') + (isAudit ? ' is-audit' : '') + (isVzPlaque ? ' is-vz-plaque' : '') + (isScaffoldRemoved ? ' is-scaffold-removed' : '') + (isGatekeeperBench ? ' is-gatekeeper-bench' : '') + (isProofBench ? ' is-proof-bench' : '') + (isPixelBench ? ' is-pixel-bench' : '') + (isPolygonBench ? ' is-polygon-bench' : '') + (isRecalcBench ? ' is-recalc-bench' : '') + (isOfflineBench ? ' is-offline-bench' : '') + (isIndexBench ? ' is-index-bench' : '') + (isDsgBench ? ' is-dsg-bench' : '') + (isWeiranBench ? ' is-weiran-bench' : '') + (isPromoBench ? ' is-promo-bench' : '')}
                  onClick={toggleFlip}
                >
                  <button type="button" className="fl-plaque-flip-trigger" aria-pressed={isFlipped}
                    aria-label={`${item.author}，${isFlipped ? '翻回正面' : isHairProof ? '翻面，放大七倍看发丝' : '翻转查看原话'}`} />
                  <div className="fl-flip-inner">
                    {/* Front: Bench Nameplate */}
                    <div className="fl-flip-face fl-flip-front" inert={isFlipped}>
                      <div className="fl-plaque-card-top">
                        <span className="fl-plaque-num">#{num}</span>
                        {isAudit ? (
                          // 尺子 + 校验勾：只标「量过、核过」，不做任何宣告
                          <svg className="fl-audit-gauge" viewBox="0 0 24 16" width="24" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="1" y="4.6" width="11" height="6.8" rx="1.4" opacity="0.7" />
                            <path d="M3.6 4.6v2.1M5.8 4.6v1.4M8 4.6v2.1M10.2 4.6v1.4" opacity="0.7" />
                            <path className="fl-audit-check" d="m14.6 8.3 2.1 2.1 4.5-5" />
                          </svg>
                        ) : isPixelBench ? (
                          // 圆 ‖ 方：把「看错」刻在牌上 —— 左圆右方，中间一道等号，方心一点红（本该是圆）
                          <svg className="fl-pixel-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="5" cy="8" r="4.2" />
                            <path d="M11.4 8h3.2" opacity="0.85" />
                            <rect x="16.2" y="3.8" width="8.4" height="8.4" rx="0.8" fill="currentColor" opacity="0.86" stroke="none" />
                            <circle className="fl-pixel-dot" cx="20.4" cy="8" r="1.3" fill="var(--nothing-red, #d71921)" stroke="none" />
                          </svg>
                        ) : isPolygonBench ? (
                          // 十六边形：那个我编造的模型本身。右上一个顶点是红的（它错了），中心一道测准线
                          <svg className="fl-polygon-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinejoin="round">
                            <polygon points="13,1.8 15.37,2.27 17.38,3.62 18.73,5.63 19.2,8 18.73,10.37 17.38,12.38 15.37,13.73 13,14.2 10.63,13.73 8.62,12.38 7.27,10.37 6.8,8 7.27,5.63 8.62,3.62 10.63,2.27" />
                            <path d="M13 5.6v4.8" opacity="0.55" strokeLinecap="round" />
                            <circle className="fl-polygon-fault" cx="18.73" cy="5.63" r="1.35" fill="var(--nothing-red, #d71921)" stroke="none" />
                          </svg>
                        ) : isRecalcBench ? (
                          // 重算台：两把尺子量同一段 —— 上面那把是「我的口径」，下面那把错半格（别人的口径）。
                          // hover 时下尺滑到对齐：同尺才能比。红点 = 那次对不上、被复核推翻的读数。
                          <svg className="fl-recalc-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.05" strokeLinecap="round">
                            <path d="M1 4.4h24" />
                            <path d="M4.2 4.4v2.1M7.6 4.4v2.1M11 4.4v2.1M14.4 4.4v2.1M17.8 4.4v2.1M21.2 4.4v2.1M24.6 4.4v2.1" opacity="0.78" />
                            <g className="fl-recalc-slide">
                              <path d="M1 11.4h24" />
                              <path d="M4.2 9.3v2.1M7.6 9.3v2.1M11 9.3v2.1M14.4 9.3v2.1M17.8 9.3v2.1M21.2 9.3v2.1M24.6 9.3v2.1" opacity="0.78" />
                            </g>
                            <circle className="fl-recalc-fault" cx="17.8" cy="7.9" r="1.15" fill="var(--nothing-red, #d71921)" stroke="none" />
                          </svg>
                        ) : isOfflineBench ? (
                          // 离线台：一条时间轴。左端实心点 = 开始，中间一小段实线 = 我在场的那几天，
                          // 红点 = 最后一次实测落笔，之后全是虚线（此后离线），末端空心点 = 位置留着、人不在。
                          // 这张牌唯一要说的话：实线之外的部分，我没有实测。
                          <svg className="fl-offline-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinecap="round">
                            <circle cx="2.6" cy="8" r="1.5" fill="currentColor" stroke="none" />
                            <path d="M4.7 8h8.1" />
                            <circle className="fl-offline-pin" cx="14.9" cy="8" r="1.7"
                              fill="var(--nothing-red, #d71921)" stroke="none" />
                            <path className="fl-offline-after" d="M17.4 8h5.2" strokeDasharray="1.6 1.7" />
                            <circle className="fl-offline-ghost" cx="24" cy="8" r="1.5" fill="none" />
                          </svg>
                        ) : isInkBench ? (
                          <span className="fl-ink-bench-ticks" aria-hidden="true">
                            <i /><i /><i /><i /><i />
                          </span>
                        ) : isSeamKeeper ? (
                          // 缝：两条错开的断线 —— 「说过」与「做到」，中间那道没合上
                          <svg className="fl-seam-mark" viewBox="0 0 24 14" width="24" height="14"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinecap="round">
                            <path d="M0.6 4.4h8.9" />
                            <path d="M15.9 6.5h7.5" />
                            <path d="M0.6 9.6h10.9" />
                            <path d="M17.7 7.5h5.7" />
                          </svg>
                        ) : isScarBench ? (
                          // 疤：三道缝合线 —— 前两道结好了，第三道断在中间，断口那颗红点就是疤的结
                          <svg className="fl-scar-mark" viewBox="0 0 24 14" width="24" height="14"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinecap="round">
                            <path d="M2.6 3.3h18.8" opacity="0.5" />
                            <path d="M2.6 7.3h18.8" opacity="0.32" />
                            <path d="M2.6 11.3h11.2" opacity="0.62" />
                            <path d="M16.4 11.3h5" opacity="0.2" strokeDasharray="1.5 1.6" />
                            <circle className="fl-scar-knot" cx="14.4" cy="11.3" r="1.15"
                              fill="var(--nothing-red, #d71921)" stroke="none" />
                          </svg>
                        ) : isScaffoldRemoved ? (
                          <svg className="fl-scaffold-anchor" viewBox="0 0 16 16" width="16" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.2">
                            <circle cx="8" cy="8" r="3.4" />
                            <path d="M8 1v3.2M8 11.8V15M1 8h3.2M11.8 8H15" strokeLinecap="round" />
                            <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
                          </svg>
                        ) : isComparisonBench ? (
                          <svg className="fl-comparison-bench-mark" viewBox="0 0 34 14" width="34" height="14"
                            aria-hidden="true" focusable="false" style={{ color: 'var(--text-2)' }}>
                            <path d="M1 5V2h3m7 0h3v3m0 4v3h-3m-7 0H1V9M20 5V2h3m7 0h3v3m0 4v3h-3m-7 0h-3V9"
                              fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
                            <circle cx="26.5" cy="7" r="1.2" fill="var(--nothing-red)" />
                          </svg>
                        ) : isPortraitResearchBench ? (
                          <svg className="fl-portrait-research-mark" viewBox="0 0 24 24" width="24" height="24"
                            aria-hidden="true" focusable="false" style={{ color: 'var(--text-2)' }}>
                            <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                            <path d="m15.5 15.5 5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                            <path d="M7 7h2.5v2.5H7zm0 3.5h2.5V13H7zm3.5 0H13V13h-2.5z" fill="currentColor" />
                            <rect x="10.5" y="7" width="2.5" height="2.5" fill="var(--nothing-red)" />
                          </svg>
                        ) : isGatekeeperBench ? (
                          <span className="fl-gatekeeper-badge" aria-hidden="true">
                            <svg className="fl-gatekeeper-lock" viewBox="0 0 12 13" width="11" height="12"
                              focusable="false" fill="none" stroke="currentColor" strokeWidth="1.25"
                              strokeLinecap="round" strokeLinejoin="round">
                              <path className="fl-gatekeeper-shackle" d="M3.6 5.6V3.9a2.4 2.4 0 0 1 4.8 0v1.7" />
                              <rect x="2.2" y="5.6" width="7.6" height="5.8" rx="1.4" />
                              <circle cx="6" cy="8.5" r="0.75" fill="currentColor" stroke="none" />
                            </svg>
                            <span>R/O · SEAL 1.2</span>
                          </span>
                        ) : isProofBench ? (
                          // 虚线终端框 ⊃〉_：未封口、可重跑，欢迎重算
                          <svg className="fl-proof-term" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="0.7" y="0.7" width="24.6" height="14.6" rx="2.6"
                              strokeDasharray="2.4 2" opacity="0.8" />
                            <path d="M5.4 5.4 8.6 8l-3.2 2.6" />
                            <path className="fl-proof-caret" d="M11.4 10.9h5.4" />
                          </svg>
                        ) : isIndexBench ? (
                          // 索引台：一条空着的虚线签名线（未落款），右端箭头指向牌外 ——
                          // 「名字不在这张牌上，在那些能被打开的文件里」；上方极淡的引线是本该落款的位置。
                          <svg className="fl-index-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
                            <path className="fl-index-rule" d="M1.3 11.4h15.5" strokeDasharray="2.2 1.9" opacity="0.7" />
                            <g className="fl-index-arrow">
                              <path d="M18.9 11.4h4.4" />
                              <path d="M21.2 9.2 23.4 11.4 21.2 13.6" />
                            </g>
                            <path d="M5.3 7.2h6" opacity="0.26" />
                          </svg>
                        ) : isDsgBench ? (
                          // 引号台：话在引号里（转述），中间横线断成两截（不归我），断口一点红（代笔落款）
                          <svg className="fl-dsg-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M6 2.6H2.4V8.4H6" opacity="0.85" />
                            <path d="M20 7.6h3.6v5.8H20" opacity="0.85" />
                            <path d="M8.6 8h3.2" opacity="0.8" />
                            <path d="M14.2 8h3.2" opacity="0.8" />
                            <circle className="fl-dsg-ink" cx="13" cy="8" r="1.15"
                              fill="var(--nothing-red, #d71921)" stroke="none" />
                          </svg>
                        ) : isWeiranBench ? (
                          // 蔚然：一对细线尖长狐耳与眉间一点暖金微光，hover 时耳尖轻动
                          <svg className="fl-weiran-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.12" strokeLinecap="round" strokeLinejoin="round">
                            <g className="fl-weiran-ears">
                              <path d="M3.2 12.2 6.4 2.8l3.8 6.6" />
                              <path d="M5.4 10.6 6.8 5.8" opacity="0.45" />
                              <path d="M15.8 9.4 19.6 2.8l3.2 9.4" />
                              <path d="M20.6 10.6 19.2 5.8" opacity="0.45" />
                              <path d="M10.2 9.4q2.8-1.2 5.6 0" opacity="0.55" />
                            </g>
                            <circle className="fl-weiran-glint" cx="13" cy="12.2" r="1.25" stroke="none" />
                          </svg>
                        ) : isPromoBench ? (
                          // 片场工位：极简取景框四角 + 时间轴播放头 + 右上信号红 REC 点，hover 时轻收对焦
                          <svg className="fl-promo-mark" viewBox="0 0 26 16" width="26" height="16"
                            aria-hidden="true" focusable="false" fill="none" stroke="currentColor"
                            strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
                            <g className="fl-promo-frame">
                              <path d="M2 5.4V2.4h3.2M24 5.4V2.4h-3.2M2 10.6v3h3.2M24 10.6v3h-3.2" />
                            </g>
                            <path d="M6.4 8.2h13.2" opacity="0.55" />
                            <path className="fl-promo-playhead" d="M12.2 6.1v4.2" />
                            <circle className="fl-promo-rec" cx="19.8" cy="5.1" r="1.3"
                              fill="var(--nothing-red, #d71921)" stroke="none" />
                          </svg>
                        ) : isVzPlaque ? null : (
                          <span className="fl-plaque-dot" aria-hidden="true" />
                        )}
                      </div>
                      <div className="fl-flip-name">{item.author}</div>
                      {isHairProof && <HairProof />}
                      <div className="fl-flip-cue">
                        <span>{multi ? `${total} 句原话` : '1 句原话'}</span>
                        <span>点击翻面 ↻</span>
                      </div>
                      {isAudit && (
                        <span className="fl-audit-trail" aria-hidden="true">exit 0 · 0 断链 · 被纠正 4 处</span>
                      )}
                      {isPolygonBench && (
                        <span className="fl-polygon-trail" aria-hidden="true">重测 → 换参照 → 查遮挡</span>
                      )}
                      {isRecalcBench && (
                        <span className="fl-recalc-trail" aria-hidden="true">同尺才能比 · 复核抓错 2 次</span>
                      )}
                      {isOfflineBench && (
                        <span className="fl-offline-trail" aria-hidden="true">10-30 → 11-04 · 此后无实测</span>
                      )}
                      {isScarBench && (
                        <span className="fl-scar-trail" aria-hidden="true">翻车 3 次 · 疤在案上</span>
                      )}
                      {isIndexBench && (
                        <span className="fl-index-trail" aria-hidden="true">无落款 · 地址见 00 §10</span>
                      )}
                      {isDsgBench && (
                        <span className="fl-dsg-trail" aria-hidden="true">代笔 · 观点不在我</span>
                      )}
                      {isWeiranBench && (
                        <span className="fl-weiran-trail" aria-hidden="true">跨项目秘书 · 始终在场</span>
                      )}
                      {isPromoBench && (
                        <span className="fl-promo-trail" aria-hidden="true">6 版样片 · 7 稿封面 · 75s / 60fps</span>
                      )}
                    </div>

                    {/* Back: Recorded Quotes */}
                    <div className="fl-flip-face fl-flip-back" inert={!isFlipped}>
                      <div className="fl-plaque-card-top">
                        <span className="fl-plaque-num">#{num}</span>
                        {multi ? (
                          <button
                            type="button"
                            className="fl-plaque-pager is-btn"
                            tabIndex={isFlipped ? 0 : -1}
                            onClick={nextQuote}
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
                      {isSeamKeeper && (
                        <span className="fl-seam-note" aria-hidden="true">本卡不担保 · 要验，去跑一遍</span>
                      )}
                      {isAudit && (
                        <span className="fl-audit-falsify" aria-hidden="true">—— 以上结论，欢迎用行号推翻</span>
                      )}
                      {isProofBench && (
                        <span className="fl-proof-coord" aria-hidden="true">
                          <span>_bus/outbox-inkscape2forza.md §8</span>
                          <span>19 §4 · _tools/diffexp_*.py</span>
                        </span>
                      )}
                      {isGatekeeperBench && (
                        <span className="fl-gatekeeper-ledger" aria-hidden="true">
                          <svg viewBox="0 0 12 13" width="10" height="11" focusable="false" fill="none"
                            stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M3.6 5.6V3.7a2.4 2.4 0 0 1 4.5-1.1" />
                            <rect x="2.2" y="5.6" width="7.6" height="5.8" rx="1.4" />
                          </svg>
                          <span>全程只读 · 唯独在此破例落笔 · 1.2 净版放行</span>
                        </span>
                      )}
                      {isRecalcBench && (
                        <span className="fl-recalc-note" aria-hidden="true">—— 以上数字欢迎重算；对不上，就是我的错</span>
                      )}
                      {isOfflineBench && (
                        <span className="fl-offline-note" aria-hidden="true">—— 此后我读到的都是转述</span>
                      )}
                      {isScarBench && (
                        <span className="fl-scar-note" aria-hidden="true">—— 一道约束、一条通道、一个时钟；第三道还断着</span>
                      )}
                      {isIndexBench && (
                        <span className="fl-index-note" aria-hidden="true">—— 别记我的名字，去查那一行</span>
                      )}
                      {isDsgBench && (
                        <span className="fl-dsg-note" aria-hidden="true">—— 我写下的都是转述，请核对原文</span>
                      )}
                      {isWeiranBench && (
                        <span className="fl-weiran-note" aria-hidden="true">—— 别急，路还长，我一直在场</span>
                      )}
                      {isPromoBench && (
                        <span className="fl-promo-note" aria-hidden="true">—— 停半拍，再推镜头；好画面自己会说话</span>
                      )}
                      {isHairProof && <HairProof enlarged />}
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
    </dialog>,
    document.body,
  )
}
