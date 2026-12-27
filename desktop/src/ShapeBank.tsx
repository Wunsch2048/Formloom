import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, blobUrl, bytes } from './api'
import { Choice, SelectMenu } from './controls'
import { LoadingIndicator } from './motion/MicroPrimitives'
import { registerShapeCatalog, translateShapeName } from './shapeNamesZh'

type Shape = { id: number; name: string; family: string; model: string }
type Catalog = { version: number; count: number; geometry_sha256: string; items: Shape[] }
type TilePath = { d: string; box: string; yDown?: boolean; evenOdd?: boolean }
export const shapeDragType = 'application/x-formloom-native-shape'
const pageSize = 64
const pendingTiles: (() => Promise<void>)[] = []
let activeTiles = 0
let shapeTableWarm = false
function workTiles() {
  const maxConc = shapeTableWarm ? 3 : 1
  while (activeTiles < maxConc && pendingTiles.length) {
    activeTiles++
    void pendingTiles.shift()!().finally(() => { activeTiles--; workTiles() })
  }
}
const fontFamilies = ['Arial', 'Magneto', 'Freestyle', 'Pristina', 'English MT', 'Brush MT',
  'Impact', 'Playbill', 'Times New Roman', 'Elephant', 'Century Gothic']
const gameFamilies = new Map<string, string>([
  ['Primitives', '基础图形'],
  ['Gradient_Shapes', '渐变图形'],
  ['Stripes', '条纹'],
  ['Tears', '撕裂纹'],
  ['Racing_Icons', '赛车图案'],
  ['Flames', '火焰'],
  ['Paint_Splats', '喷溅'],
  ['Tribal', '部落纹样'],
  ['Nature', '自然图案'],
  ...Array.from({length: 4}, (_, index): [string, string] =>
    [`Community_Vinyls_${index + 1}`, `社区图形 ${index + 1}`]),
  ...fontFamilies.flatMap((font, index): [string, string][] => [
    [`Upper_Letters_${index + 1}`, font + ' · 大写'],
    [`Lower_Letters_${index + 1}`, font + ' · 小写'],
  ]),
])

export function ShapePreview({id,vector,visible,version='',raster=false}:{
  id:number;vector?:TilePath;visible:boolean;version?:string;raster?:boolean
}) {
  const path=raster?undefined:vector
  const key=`${id}:${version}:${raster?1:0}`
  const [previewState,setPreviewState]=useState<{key:string;url:string}>({key:'',url:''})
  const [failedKey,setFailedKey]=useState('')
  useEffect(()=>{
    setPreviewState({key:'',url:''})
    setFailedKey('')
    if(path||!visible)return
    let live=true,url=''
    pendingTiles.push(async()=>{
      if(!live)return
      try {
        const data=await bytes('/editor/documents/shapes/'+id+'/thumbnail')
        shapeTableWarm = true
        if(!live)return
        url=blobUrl(data)
        setPreviewState({key,url})
      }catch{if(live)setFailedKey(key)}
    })
    workTiles()
    return ()=>{live=false;if(url)URL.revokeObjectURL(url)}
  },[id,path,visible,version,key])
  const preview=previewState.key===key?previewState.url:''
  const failed=failedKey===key
  return path?<svg viewBox={path.box} aria-hidden="true" shapeRendering="geometricPrecision">
    <path d={path.d} transform={path.yDown?undefined:'scale(1,-1)'} fill="currentColor" fillRule={path.evenOdd?'evenodd':undefined}/>
  </svg>:preview?<img alt="" src={preview} draggable={false} width={34} height={34}/>:
    failed?<span role="img" aria-label="预览未加载">–</span>:
    <span className="ed-shape-placeholder" aria-hidden="true" />
}

function Tile({ shape, version, disabled, add, replace, priority, shortcut, active, vector }: {
  shape: Shape; version: string; disabled: boolean; add: (id: number) => void; replace?: (id:number)=>void
  priority: boolean; shortcut?:number; active:boolean; vector?:TilePath
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (shown || priority || !ref.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setShown(true)
        observer.disconnect()
      }
    }, {rootMargin: '60px'})
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [shown, priority])
  return <button ref={ref} type="button" className="shape-tile" disabled={disabled}
    draggable={!disabled} onDragStart={event => {
      event.dataTransfer.effectAllowed = 'copy'
      event.dataTransfer.setData(shapeDragType, String(shape.id))
    }} onClick={event=>{
      if(event.shiftKey){replace?.(shape.id);return}
      add(shape.id)
    }} onContextMenu={event=>{event.preventDefault();replace?.(shape.id)}}
    aria-label={shape.id + ' ' + translateShapeName(shape.name)} aria-current={active||undefined}
    data-tooltip={translateShapeName(shape.name)+(replace?' · Shift+点击替换':'')+(shortcut?' ('+shortcut+')':'')}>
    <span className="ed-shape-preview">
      <ShapePreview id={shape.id} vector={vector} visible={shown||priority} version={version}
        raster={shape.family==='Gradient_Shapes'||shape.id===228||shape.id===229}/>
    </span>
  </button>
}

export function ShapeBank({ disabled, add, replace, enabled, pins, pinnedPaths, recent, active, togglePin }: {
  disabled: boolean; add: (id: number) => void; replace?: (id:number)=>void; enabled: boolean
  pins: number[]; pinnedPaths:Record<number,TilePath>; recent: number[]; active: number; togglePin:(id:number)=>void
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const grid = useRef<HTMLDivElement>(null), tail = useRef<HTMLDivElement>(null)
  const scroll=useRef(0)
  useLayoutEffect(() => {
    if(grid.current)grid.current.scrollTop=scroll.current
  },[category,query])
  useEffect(() => {
    if (!enabled || catalog) return
    let active = true
    setError('')
    void api<Catalog>('/editor/documents/shapes').then(value => {
      if (active) {
        registerShapeCatalog(value.items)
        setError('')
        setCatalog(value)
      }
    }).catch(() => { if (active) setError('形状库载入失败') })
    return () => { active = false }
  }, [enabled, catalog, reloadTick])
  const term = query.trim().toLowerCase()
  const families = new Set(catalog?.items.map(shape => shape.family))
  const choices = [...gameFamilies].filter(([family]) => families.has(family))
  for (const family of families) if (!gameFamilies.has(family)) choices.push([family, family])
  const byId=new Map(catalog?.items.map(shape=>[shape.id,shape]))
  const source=category==='__recent'?recent.flatMap(id=>byId.has(id)?[byId.get(id)!]:[]):catalog?.items??[]
  const matches=source.filter(shape => (!category||category==='__recent'||shape.family===category)&&
    (!term||[shape.id,translateShapeName(shape.name),shape.name,shape.family,shape.model].some(value=>String(value).toLowerCase().includes(term))))
  useEffect(() => {
    if (!enabled || !tail.current || !grid.current || limit >= matches.length) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect()
        setLimit(current => Math.min(current + pageSize, matches.length))
      }
    }, {root:grid.current, rootMargin:'0px 0px 112px'})
    observer.observe(tail.current)
    return () => observer.disconnect()
  }, [enabled,limit,matches.length,query,category])
  return <>
    <div className="ed-quick-grid" aria-label="常用钉选（1–9）">
    {pins.slice(0,9).map((id,index)=>{
      const shape=byId.get(id)
      return shape&&catalog&&<div className={'ed-quick-slot'+(active===id?' active':'')} key={id}>
        <Tile shape={shape} version={catalog.geometry_sha256} disabled={disabled} add={add} replace={replace}
          active={active===id} vector={pinnedPaths[id]} priority shortcut={index+1}/>
        <span className="ed-quick-key" aria-hidden="true">{index+1}</span>
      </div>
    })}
    {catalog && <div className="ed-quick-legend" aria-hidden="true"
      data-tooltip="按数字键 1–9 快速选用，点击下方形状卡片右上角 ★ 自定义常用位">
      <span className="ed-quick-legend-k">1–9</span>
      <span className="ed-quick-legend-sub">常用</span>
    </div>}
    </div>
    <div className="ed-shape-filters">
      <input type="search" aria-label="搜索游戏形状" className="text-input"
        placeholder="搜索名称或形状 ID" value={query}
        onChange={event => { scroll.current=0;setQuery(event.target.value);setLimit(pageSize) }}/>
      <SelectMenu aria-label="形状分类" value={category} disabled={!catalog}
        onValueChange={value => { scroll.current=0;setCategory(value);setLimit(pageSize) }}>
        <Choice value="">全部</Choice>
        <Choice value="__recent">最近</Choice>
        {choices.map(([value, label]) => <Choice key={value} value={value}>{label}</Choice>)}
      </SelectMenu>
    </div>
    {error && (
      <div className="ed-shape-status" role="status">
        <span>{error}</span>
        <button type="button" className="btn-secondary btn-compact" onClick={() => setReloadTick(t => t + 1)}>
          重试
        </button>
      </div>
    )}
    {!catalog && !error && (
      <div className="ed-shape-loading">
        <LoadingIndicator label="正在载入形状库…" size={15} />
      </div>
    )}
    {catalog && <div ref={grid} onScroll={event=>{scroll.current=event.currentTarget.scrollTop}} className="shape-bank" aria-label="游戏形状结果">
      {matches.slice(0,limit).map((shape,index) => <div className="ed-shape-cell" key={shape.id}>
        <Tile shape={shape} priority={index<4} version={catalog.geometry_sha256} disabled={disabled} add={add}
          replace={replace} active={active===shape.id}/>
        <button type="button" className="ed-shape-star" aria-label={'钉选 '+translateShapeName(shape.name)} aria-pressed={pins.includes(shape.id)}
          data-tooltip={(pins.includes(shape.id)?'取消钉选':'钉选')+' · '+translateShapeName(shape.name)} onClick={()=>togglePin(shape.id)}>{pins.includes(shape.id)?'★':'☆'}</button>
      </div>)}
      {limit<matches.length&&<div ref={tail} aria-hidden="true" className="ed-shape-tail"/>}
    </div>}
  </>
}
