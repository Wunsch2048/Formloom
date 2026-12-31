import {memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import { Range, SliderReset } from './controls'
import {api} from './api'
import type {flatten} from './editorModel'
import { Seg, Switch } from './ui'
import { SmoothCollapse } from './motion/MicroPrimitives'
import type {Box, Layer, Path, Point} from './editorModel'
import { localMatrix, lookup, parentMatrix, reindex, setLocalMatrix, siblings } from './editorModel'

export const MIN_CANVAS_ZOOM=.25
export const MAX_CANVAS_ZOOM=24
export function wheelPixels(event:WheelEvent, height:number) {
  const factor=event.deltaMode===1?16:event.deltaMode===2?height:1
  return {x:event.deltaX*factor,y:event.deltaY*factor}
}
export function wheelSteps(event:WheelEvent) {
  const unit=event.deltaMode===1?3:event.deltaMode===2?1:100
  return Math.sign(event.deltaY)*Math.max(1,Math.round(Math.abs(event.deltaY)/unit))
}

type VectorShape={d:string;coverage?:{bounds:[number,number,number,number];png:string}}
type DrawRow=ReturnType<typeof flatten>[number]
const vectorCache=new Map<number,VectorShape>()
const pendingVectors=new Set<number>()
const unavailableVectors=new Set<number>()
const vectorListeners=new Set<()=>void>()
const vectorQueue:number[][]=[]
let vectorRequests=0
function loadVectors() {
  while(vectorRequests<2&&vectorQueue.length){
    const ids=vectorQueue.shift()!
    vectorRequests++
    void api<{paths:Record<number,VectorShape>}>('/editor/documents/shapes/paths',{ids})
      .then(({paths})=>{
        for(const id of ids){
          const shape=paths[id]
          if(shape)vectorCache.set(id,shape)
          else unavailableVectors.add(id)
        }
      }).catch(()=>{}).finally(()=>{
        for(const id of ids)pendingVectors.delete(id)
        vectorRequests--
        for(const listener of vectorListeners)listener()
        loadVectors()
      })
  }
}
export function useShapeVectors(idsKey:string,enabled:boolean) {
  const [version,refresh]=useState(0)
  useEffect(()=>{
    if(!enabled)return
    const updated=()=>refresh(v=>v+1)
    vectorListeners.add(updated)
    const ids=idsKey?idsKey.split(',').map(Number).filter(id=>!vectorCache.has(id)&&
      !pendingVectors.has(id)&&!unavailableVectors.has(id)):[]
    for(let i=0;i<ids.length;i+=12){
      const batch=ids.slice(i,i+12)
      for(const id of batch)pendingVectors.add(id)
      vectorQueue.push(batch)
    }
    loadVectors()
    return ()=>{vectorListeners.delete(updated)}
  },[enabled,idsKey])
  // A read-only snapshot gives memoized trees a stable dependency.
  return useRefShapeSnapshot(idsKey,version)
}
function useRefShapeSnapshot(idsKey:string,version:number) {
  const snapshot=useRef<{key:string;version:number;shapes:Record<number,VectorShape>}|null>(null)
  if(snapshot.current?.key!==idsKey||snapshot.current?.version!==version){
    const shapes:Record<number,VectorShape>={}
    if(idsKey)for(const key of idsKey.split(',')){
      const id=Number(key),shape=vectorCache.get(id)
      if(shape)shapes[id]=shape
    }
    snapshot.current={key:idsKey,version,shapes}
  }
  return snapshot.current.shapes
}

const featherWord=228
function featherColor(row:DrawRow){return colorHex(row.node.color).slice(1)}
export function FeatherDefs({prefix,colors}:{prefix:string;colors:string[]}){
  return <defs>{colors.map(color=><radialGradient key={color} id={prefix+'-feather-'+color}
    gradientUnits="userSpaceOnUse" cx="0" cy="0" r="64">
    <stop offset="0" stopColor={'#'+color}/><stop offset="1" stopColor={'#'+color} stopOpacity="0"/>
  </radialGradient>)}</defs>
}

const LeafUse=memo(function LeafUse({href,transform,fill,opacity,soft}:{
  href:string;transform:string;fill:string;opacity:number;soft?:string
}) {
  return <use href={href} transform={transform} fill={fill} opacity={opacity} mask={soft}/>
})
export function VectorDefs({prefix,ids,shapes,fallback}:{prefix:string;ids:number[];shapes:Record<number,VectorShape>;fallback:(id:number)=>string}) {
  return <defs>{ids.map(id=>{
    const shape=shapes[id]
    const coverage=shape?.coverage
    return <g key={id}>
      <path id={prefix+'-path-'+id} d={shape?.d??fallback(id)} fillRule="nonzero" vectorEffect="non-scaling-stroke"/>
      {coverage&&<mask id={prefix+'-soft-'+id} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse"
        x={coverage.bounds[0]} y={coverage.bounds[1]} width={coverage.bounds[2]} height={coverage.bounds[3]} style={{maskType:'alpha'}}>
        <image href={'data:image/png;base64,'+coverage.png} x={coverage.bounds[0]} y={coverage.bounds[1]}
          width={coverage.bounds[2]} height={coverage.bounds[3]} preserveAspectRatio="none"/>
      </mask>}
    </g>
  })}</defs>
}
type WorldBox={x:number;y:number;width:number;height:number}
type PictureRun={start:number;end:number;svg:string}
function staticPictureRuns(rows:DrawRow[],changing:Path[],shapes:Record<number,VectorShape>,area:WorldBox):PictureRun[]{
  if(rows.length<144||!changing.length)return []
  const runs:PictureRun[]=[]
  for(let i=0;i<rows.length;){
    const stationary=(row:DrawRow)=>!row.node.is_mask&&!!shapes[row.node.type]&&!changing.some(path=>pathContains(path,row.path))
    if(!stationary(rows[i])){i++;continue}
    const start=i
    while(i<rows.length&&stationary(rows[i]))i++
    if(i-start<128)continue
    const slice=rows.slice(start,i)
    const ids=new Set(slice.map(row=>Number(row.node.type)))
    const defs:string[]=[]
    for(const id of ids){
      const {d,coverage}=shapes[id]
      defs.push('<path id="s'+id+'" d="'+d+'" fill-rule="nonzero"/>')
      if(coverage&&id!==featherWord){
        const [x,y,w,h]=coverage.bounds
        defs.push('<mask id="m'+id+'" maskUnits="userSpaceOnUse" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+
          '" style="mask-type:alpha"><image x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+
          '" preserveAspectRatio="none" href="data:image/png;base64,'+coverage.png+'"/></mask>')
      }
    }
    const featherColors=new Set(slice.filter(row=>row.node.type===featherWord&&shapes[featherWord].coverage).map(featherColor))
    for(const color of featherColors)defs.push('<radialGradient id="f'+color+'" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="64">'+
      '<stop offset="0" stop-color="#'+color+'"/><stop offset="1" stop-color="#'+color+'" stop-opacity="0"/></radialGradient>')
    const ink=slice.filter(row=>row.node.alpha!==0).map(row=>{
      const id=Number(row.node.type),coverage=shapes[id].coverage
      const fill=id===featherWord&&coverage?'url(#f'+featherColor(row)+')':colorHex(row.node.color)
      return '<use href="#s'+id+'" transform="'+row.pose.toString()+'" fill="'+fill+
        '" opacity="'+(row.node.alpha??255)/255+'"'+(coverage&&id!==featherWord?' mask="url(#m'+id+')"':'')+'/>'
    })
    runs.push({start,end:i,svg:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+
      [area.x,area.y,area.width,area.height].join(' ')+'" shape-rendering="geometricPrecision"><defs>'+
      defs.join('')+'</defs>'+ink.join('')+'</svg>'})
  }
  return runs
}
function useStaticPictures(rows:DrawRow[]|undefined,changing:Path[]|undefined,shapes:Record<number,VectorShape>,area:WorldBox){
  const {x,y,width,height}=area
  const plan=useMemo(()=>rows&&changing?staticPictureRuns(rows,changing,shapes,{x,y,width,height}):[],
    [rows,changing,shapes,x,y,width,height])
  const [cache,setCache]=useState<{plan:PictureRun[];images:Map<number,{end:number;src:string}>}|null>(null)
  useEffect(()=>{
    if(!plan.length)return
    let active=true
    const links=plan.map(run=>URL.createObjectURL(new Blob([run.svg],{type:'image/svg+xml'})))
    void Promise.all(links.map(async(src,i)=>{
      const image=new Image()
      image.src=src
      await image.decode()
      return [plan[i].start,{end:plan[i].end,src}] as const
    })).then(images=>{if(active)setCache({plan,images:new Map(images)})}).catch(()=>{})
    return ()=>{active=false;for(const link of links)URL.revokeObjectURL(link)}
  },[plan])
  return cache?.plan===plan?cache.images:null
}

export function VectorLayers({rows,shapes,prefix,scope,area,registered,stationaryBase,stationaryArea=area,changing,uniformGroup=false,tint}:{
  rows:DrawRow[];shapes:Record<number,VectorShape>;prefix:string;scope:string;area:WorldBox;registered:boolean
  stationaryBase?:DrawRow[];stationaryArea?:WorldBox;changing?:Path[];uniformGroup?:boolean
  tint?:{hex:string;layers:ReadonlySet<Layer>}
}) {
  const baseSegments=useMemo(()=>registered&&stationaryBase?{
    backing:stationaryBase.filter(row=>row.path[0]===0),
    portrait:stationaryBase.filter(row=>row.path[0]===1),
    over:stationaryBase.filter(row=>row.path[0]>1),
  }:undefined,[registered,stationaryBase])
  const mainPictures=useStaticPictures(registered||uniformGroup?undefined:stationaryBase,changing,shapes,stationaryArea)
  const backingPictures=useStaticPictures(uniformGroup?undefined:baseSegments?.backing,changing,shapes,stationaryArea)
  const portraitPictures=useStaticPictures(uniformGroup?undefined:baseSegments?.portrait,changing,shapes,stationaryArea)
  const overlayPictures=useStaticPictures(uniformGroup?undefined:baseSegments?.over,changing,shapes,stationaryArea)
  function paint(row:DrawRow,mask=false,opacityOverride?:number){
    const id=Number(row.node.type)
    const feather=id===featherWord&&!!shapes[id]?.coverage&&!mask
    const hex=tint?.layers.has(row.node)?tint.hex:colorHex(row.node.color)
    return <LeafUse key={row.path.join('.')} href={'#'+prefix+'-path-'+id} transform={row.pose.toString()}
      fill={mask?'black':feather?'url(#'+prefix+'-feather-'+hex.slice(1)+')':hex}
      opacity={mask?1:opacityOverride ?? (row.node.alpha??255)/255}
      soft={!feather&&shapes[id]?.coverage?'url(#'+prefix+'-soft-'+id+')':undefined}/>
  }
  function composite(items:DrawRow[],namespace:string,background?:ReactNode){
    const masks:ReactNode[]=[]
    const pictures=uniformGroup?null:namespace==='main'?mainPictures:namespace==='backing'?backingPictures:
      namespace==='portrait'?portraitPictures:overlayPictures
    let rendered=background?[background]:[]
    for(let i=0;i<items.length;i++){
      const picture=pictures?.get(i)
      if(picture){
        rendered.push(<image key={'static-'+i} data-editor-static="" href={picture.src} {...stationaryArea} preserveAspectRatio="none"/>)
        i=picture.end-1
        continue
      }
      const row=items[i]
      if(!row.node.is_mask){
        if(uniformGroup && row.path.length>1){
          const groupKey=row.path.slice(0,-1).join('.')
          let j=i
          while(j+1<items.length && !items[j+1].node.is_mask && items[j+1].path.length>1 && items[j+1].path.slice(0,-1).join('.')===groupKey) j++
          const run=items.slice(i,j+1).filter(r=>r.node.alpha!==0)
          if(run.length>1){
            const maxAlpha=Math.max(...run.map(r=>r.node.alpha??255))
            if(maxAlpha>0 && maxAlpha<255){
              rendered.push(
                <g key={'ug-'+namespace+'-'+i} opacity={maxAlpha/255}>
                  {run.map(r=>paint(r,false,(r.node.alpha??255)/maxAlpha))}
                </g>
              )
              i=j
              continue
            }
          }
        }
        if(row.node.alpha!==0)rendered.push(paint(row))
        continue
      }
      const start=i
      while(i+1<items.length&&items[i+1].node.is_mask)i++
      if(!rendered.length)continue
      const id=prefix+'-cut-'+scope+'-'+namespace+'-'+start
      masks.push(<mask key={id} id={id} maskUnits="userSpaceOnUse" {...area} style={{maskType:'luminance'}}>
        <rect {...area} fill="white"/>{items.slice(start,i+1).map(item=>paint(item,true))}
      </mask>)
      rendered=[<g key={id} mask={'url(#'+id+')'}>{rendered}</g>]
    }
    return <><defs>{masks}</defs>{rendered}</>
  }
  if(!registered)return composite(rows,'main')
  const backing=rows.filter(row=>row.path[0]===0)
  const portrait=rows.filter(row=>row.path[0]===1)
  return composite(rows.filter(row=>row.path[0]>1),'over',<g key="registered">
    {composite(backing,'backing')}
    {composite(portrait,'portrait')}
  </g>)
}
export function VectorHover({rows,prefix,area,className='ed-hover-outline',maskSuffix='-hover-mask'}:{rows:DrawRow[];prefix:string;area:WorldBox;className?:string;maskSuffix?:string}) {
  if(!rows.length)return null
  if(rows.length>64){
    let minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity
    for(const row of rows){
      const [l,b,r,t]=row.box
      if(!Number.isFinite(l)||!Number.isFinite(b)||!Number.isFinite(r)||!Number.isFinite(t))continue
      if(l<minX)minX=l
      if(b<minY)minY=b
      if(r>maxX)maxX=r
      if(t>maxY)maxY=t
    }
    if(!Number.isFinite(minX)||!Number.isFinite(minY)||!Number.isFinite(maxX)||!Number.isFinite(maxY))return null
    return <rect x={minX} y={minY} width={Math.max(0,maxX-minX)} height={Math.max(0,maxY-minY)}
      fill="none" className={className} vectorEffect="non-scaling-stroke"/>
  }
  const id=prefix+maskSuffix
  const silhouette=(row:DrawRow,outline=false)=><use key={row.path.join('.')} href={'#'+prefix+'-path-'+row.node.type}
    transform={row.pose.toString()} fill={outline?'none':'black'}
    className={outline?className:undefined} vectorEffect={outline?'non-scaling-stroke':undefined}/>
  return <>
    <defs><mask id={id} maskUnits="userSpaceOnUse" {...area} style={{maskType:'luminance'}}>
      <rect {...area} fill="white"/>{rows.map(row=>silhouette(row))}
    </mask></defs>
    <g mask={'url(#'+id+')'}>{rows.map(row=>silhouette(row,true))}</g>
  </>
}

export type RGB = [number,number,number]
export const clamp = (v:number, min=0, max=1) => Math.min(max,Math.max(min,v))
export const rgbHex = (value:string):RGB => value.slice(1).match(/../g)!.map(v=>parseInt(v,16)) as RGB
export const colorHex = (c:number[] = [255,255,255]) =>
  '#' + c.map(v=>v.toString(16).padStart(2,'0')).join('')
export function rgbHsv(color:number[]) {
  const [r,g,b] = color.map(value=>value/255)
  const value=Math.max(r,g,b), span=value-Math.min(r,g,b)
  const angle=span===0?0:value===r?(g-b)/span:value===g?2+(b-r)/span:4+(r-g)/span
  return [((angle/6)%1+1)%1, value ? span/value : 0, value]
}
export function hsvRgb([h,s,v]:number[]):RGB {
  h=(h%1+1)%1; s=clamp(s); v=clamp(v)
  return [5,3,1].map(offset=>{
    const k=(offset+h*6)%6
    return Math.round(255*(v-v*s*Math.max(0,Math.min(k,4-k,1))))
  }) as RGB
}
export async function imagePixels(url:string) {
  const image=new Image()
  image.src=url
  await image.decode()
  const scale=Math.min(1,1024/Math.max(image.naturalWidth,image.naturalHeight))
  const surface=document.createElement('canvas')
  surface.width=Math.max(1,Math.round(image.naturalWidth*scale))
  surface.height=Math.max(1,Math.round(image.naturalHeight*scale))
  const ctx=surface.getContext('2d',{willReadFrequently:true})!
  ctx.drawImage(image,0,0,surface.width,surface.height)
  return ctx.getImageData(0,0,surface.width,surface.height)
}
export function samplePixel(image:ImageData | null, u:number,v:number) {
  if (!image || u<0 || u>=1 || v<0 || v>=1) return null
  const i=4*(Math.floor(v*image.height)*image.width+Math.floor(u*image.width))
  return image.data[i+3]>=1 ? Array.from(image.data.subarray(i,i+4)) : null
}
export function referenceColors(image:ImageData) {
  const bins = new Map<number,{rgb:RGB; weight:number}>()
  const step=Math.max(1,Math.floor(Math.sqrt(image.width*image.height/11200)))
  for (let y=0;y<image.height;y+=step) for(let x=0;x<image.width;x+=step) {
    const p=(y*image.width+x)*4
    const [r,g,b,a]=image.data.subarray(p,p+4)
    if(a<40) continue
    const key=(r>>4)*256+(g>>4)*16+(b>>4)
    const bin=bins.get(key) ?? {rgb:[0,0,0],weight:0}
    bin.weight+=a
    bin.rgb[0]+=r*a; bin.rgb[1]+=g*a; bin.rgb[2]+=b*a
    bins.set(key,bin)
  }
  const cells=[...bins.values()].map(({rgb,weight})=>({rgb:rgb.map(v=>v/weight) as RGB,weight}))
  if(!cells.length) return []
  const channels=[0,1,2]
  const splitInfo=(box:typeof cells)=>{
    const range=channels.map(c=>Math.max(...box.map(v=>v.rgb[c]))-Math.min(...box.map(v=>v.rgb[c])))
    const axis=range.indexOf(Math.max(...range))
    return {axis,score:range[axis]*Math.sqrt(box.reduce((s,b)=>s+b.weight,0))}
  }
  const boxes=[cells]
  while(boxes.length<16) {
    const best=boxes.map((box,index)=>({...splitInfo(box),index})).filter(b=>b.score>0)
      .sort((a,b)=>b.score-a.score)[0]
    if(!best) break
    const box=boxes[best.index].sort((a,b)=>a.rgb[best.axis]-b.rgb[best.axis])
    const half=box.reduce((s,b)=>s+b.weight,0)/2
    let i=0, acc=0
    while(i<box.length-1 && acc<half) acc+=box[i++].weight
    boxes.splice(best.index,1,box.slice(0,i),box.slice(i))
  }
  return boxes.map(box=>{
    const weight=box.reduce((s,b)=>s+b.weight,0)
    return colorHex(channels.map(c=>Math.round(box.reduce((s,b)=>s+b.rgb[c]*b.weight,0)/weight)))
  }).sort((a,b)=>rgbHsv(rgbHex(a))[2]-rgbHsv(rgbHex(b))[2])
}

export const KEY_SHAPES=[136,139,228,102,103,101,112,128,104,129,138,229]
export const tools={
  select:['选择与变换','V','M4 3l14 11-7 1-3 6z'],
  draw:['连续落笔','S','M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3'],
  sample:['画布吸管','I','M8 13l8-8m-2-2l7 7M5 15l-2 6 6-2 8-8-4-4z'],
  mask:['蒙版落笔','M','M4 4h16v16H4zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0'],
  hand:['抓手平移','H','M8 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7c0 4-3 6-7 6s-6-2-8-6c-1-2 1-3 3-1'],
  reference:['对位参考图','R','M5 6h14v12H5zM2 9V3h6m8 0h6v6m0 6v6h-6m-8 0H2v-6M6 16l4-4 2 2 2-4 4 6'],
} as const
export type Tool = keyof typeof tools
export function ToolGlyph({path}:{path:string}) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" shapeRendering="geometricPrecision" aria-hidden="true"><path d={path}/></svg>
}
export const keys = {
  duplicate: 'Ctrl+D', copy: 'Ctrl+C', paste: 'Ctrl+V', undo: 'Ctrl+Z', redo: 'Ctrl+Y', save: 'Ctrl+S',
  top: 'Ctrl+]', up: ']', down: '[', bottom: 'Ctrl+[',
  group: 'Ctrl+G', ungroup: 'Ctrl+Shift+G', hidden: 'Ctrl+Shift+H', lock: 'Ctrl+Shift+L',
  flipH: 'Shift+H', flipV: 'Shift+V', remove: 'Del', all: 'Ctrl+A',
  enter: 'Enter', parent: 'Shift+Enter', next: 'Tab', previous: 'Shift+Tab',
  fit: 'Shift+1', focus: 'Shift+2', reset: '0', zoomIn: 'Ctrl+=', zoomOut: 'Ctrl+-',
  peek: '\\', help: '?',
  collapse: 'Alt+L', rename: 'Ctrl+R / F2', focusMode: 'Ctrl+\\', mirror: 'Alt+Shift+D',
}
export const rebindable = {
  ...Object.fromEntries(Object.values(tools).map(([name,key])=>[key,name])),
  [keys.undo]:'撤销', [keys.redo]:'重做', [keys.copy]:'拷贝', [keys.paste]:'粘贴',
  [keys.duplicate]:'复制图层', [keys.group]:'编组', [keys.ungroup]:'解组',
  [keys.flipH]:'水平翻转', [keys.flipV]:'垂直翻转', [keys.focusMode]:'专注绘图',
} as Record<string,string>
export type EditorKeyBindings = Record<string,string>
export function editorChord(e:KeyboardEvent|React.KeyboardEvent) {
  const key=e.code==='Backslash'?'\\':e.key.length===1?e.key.toUpperCase():e.key
  return (e.ctrlKey||e.metaKey?'Ctrl+':'')+(e.altKey?'Alt+':'')+(e.shiftKey?'Shift+':'')+key
}
const reservedEditorKeys=new Set([
  ...Object.keys(rebindable), ...Object.values(keys),
  'Q','E','Shift+Q','Shift+E','Ctrl+Shift+Z','Ctrl+S','Ctrl+W','Ctrl+F','Ctrl+T','Ctrl+N',
  'Ctrl+O','Ctrl+P','Ctrl+L','Ctrl+R','Ctrl+X','Ctrl+B','Ctrl+I','Ctrl+K','Ctrl+U',
  'Ctrl+J','Ctrl+H','Ctrl+E','Ctrl+Q','Ctrl+M',
])
const shortcuts = [
  {title:'工具', rows:[...Object.values(tools).map(([name,key])=>[name,key]),
    ['临时抓手（选择工具）','Space + 拖动'],['临时取色（选择工具）','Alt+单击'],['常用形状','1–9'],
    ['等比落笔','Shift+拖动'],['中心落笔','Alt+拖动'],['替换形状','形状库右键 / Shift+点击']]},
  {title:'编辑与复制', rows:[['保存工程 / 贴图',keys.save],['复制图层',keys.duplicate],['镜像复制',keys.mirror],
    ['拷贝到剪贴板',keys.copy],['粘贴',keys.paste],['拖出副本（选择工具）','Alt+拖动图层'],
    ['撤销',keys.undo],['重做',keys.redo,'Ctrl+Shift+Z'],['删除',keys.remove],['水平翻转',keys.flipH],['垂直翻转',keys.flipV],
    ['移动 / 快移 / 精调 0.2','方向键 / Shift+方向键 / Alt+方向键'],
    ['旋转 1° / 15°','Q / E','Shift+Q / Shift+E'],['滚轮旋转 1° / 15°','Alt+滚轮','Alt+Shift+滚轮'],
    ['按 15° 旋转','Shift+拖外角手柄'],['斜切','Ctrl+拖边侧手柄'],
    ['网格吸附（开启后）','先拖图层，再按 Shift']]},
  {title:'图层与编组', rows:[['重叠图层直选','右键 / Alt+右键'],['锁定当前层精修','双击单层 / 底栏锁'],['解锁 / 取消选择','Esc'],['移至顶层',keys.top],['上移一层',keys.up],['下移一层',keys.down],['移至底层',keys.bottom],
    ['编组',keys.group],['解组',keys.ungroup],['隐藏 / 显示',keys.hidden],['锁定 / 解锁',keys.lock],
    ['全选同级',keys.all],['进入编组',keys.enter],['选回父编组',keys.parent],['切换同级图层','Tab / Shift+Tab'],
    ['列表范围选层','Shift+点击'],['画布切换多选','Shift/Ctrl+点击'],['全部折叠',keys.collapse],['重命名',keys.rename]]},
  {title:'视图与缩放', rows:[['适应画布',keys.fit,keys.reset,'中键双击'],['聚焦所选',keys.focus],
    ['放大',keys.zoomIn],['缩小',keys.zoomOut],['缩放画布','滚轮'],['缩放底图（对位工具）','滚轮'],
    ['对位时缩放画布','Ctrl/Meta+滚轮'],['平移画布','中键拖动'],['横向平移','Shift+滚轮'],
    ['临时透视底图','按住 '+keys.peek],['专注绘图',keys.focusMode],['快捷键',keys.help]]},
  {title:'调色板', rows:[['色相 1° / 10°','方向键 / Shift+方向键'],['饱和度和明度','方向键'],['切换固定（聚焦图钉）','空格 / Enter']]},
]

type PopupAnchor = {x:number;y:number;fromRight?:boolean;above?:boolean;trigger?:HTMLElement|null}
function Popup({anchor,close,label,className,menu=false,pinned=false,boundary,children}:{
  anchor:PopupAnchor; close:()=>void; label:string; className?:string; menu?:boolean; pinned?:boolean;
  boundary?:HTMLElement|null; children:ReactNode
}) {
  const root=useRef<HTMLDivElement>(null), restore=useRef(document.activeElement)
  const [position,setPosition]=useState<{left:number;top:number;maxWidth?:number;maxHeight?:number}>({left:anchor.x,top:anchor.y})
  const closeRef=useRef(close), triggerRef=useRef(anchor.trigger)
  const pinnedRef=useRef(pinned)
  closeRef.current=close
  triggerRef.current=anchor.trigger
  pinnedRef.current=pinned
  useLayoutEffect(()=>{
    const el=root.current!
    const viewport=boundary?.closest('.fl-main-viewport')
    function positionPopup(){
      const area=boundary?.getBoundingClientRect()
      const clip=viewport?.getBoundingClientRect()
      const minX=Math.max(0,area?.left??0,clip?.left??0)+8
      const minY=Math.max(0,area?.top??0,clip?.top??0)+8
      const maxX=Math.min(window.innerWidth,area?.right??Infinity,clip?.right??Infinity)-8
      const maxY=Math.min(window.innerHeight,area?.bottom??Infinity,clip?.bottom??Infinity)-8
      const maxWidth=Math.max(0,maxX-minX),maxHeight=Math.max(0,maxY-minY)
      const width=Math.min(el.offsetWidth,maxWidth),height=Math.min(el.offsetHeight,maxHeight)
      const left=anchor.x-(anchor.fromRight?width:0)
      const top=anchor.y-(anchor.above?height:0)
      const coords={left:clamp(left,minX,Math.max(minX,maxX-width)),
        top:clamp(top,minY,Math.max(minY,maxY-height)),
        maxWidth:boundary?maxWidth:undefined,maxHeight:boundary?maxHeight:undefined}
      setPosition(old=>old.left===coords.left&&old.top===coords.top&&old.maxWidth===coords.maxWidth&&old.maxHeight===coords.maxHeight?old:coords)
    }
    positionPopup()
    const resize=new ResizeObserver(positionPopup)
    resize.observe(el)
    if(boundary)resize.observe(boundary)
    if(viewport)resize.observe(viewport)
    window.addEventListener('resize',positionPopup)
    if(boundary)window.addEventListener('scroll',positionPopup,true)
    return ()=>{
      resize.disconnect()
      window.removeEventListener('resize',positionPopup)
      if(boundary)window.removeEventListener('scroll',positionPopup,true)
    }
  },[anchor.x,anchor.y,anchor.fromRight,anchor.above,boundary])
  useEffect(()=>{
    const el=root.current!
    el.focus({preventScroll:true})
    const outside=(event:globalThis.PointerEvent)=>{
      if(!pinnedRef.current&&!el.contains(event.target as Node)&&!triggerRef.current?.contains(event.target as Node))closeRef.current()
    }
    const escape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&(!pinnedRef.current||el.contains(document.activeElement))){
        event.preventDefault();event.stopImmediatePropagation();closeRef.current()
      }
    }
    window.addEventListener('pointerdown',outside,true)
    window.addEventListener('keydown',escape,true)
    return ()=>{
      window.removeEventListener('pointerdown',outside,true)
      window.removeEventListener('keydown',escape,true)
      if(el.contains(document.activeElement) && restore.current instanceof HTMLElement){
        window.dispatchEvent(new CustomEvent('formloom:clear-tooltip'))
        restore.current.focus({preventScroll:true})
      }
    }
  },[])
  const popOrigin = `${anchor.above ? 'bottom' : 'top'} ${anchor.fromRight ? 'right' : 'left'}`
  return createPortal(<div ref={root} role={menu?'menu':'dialog'} aria-label={label} tabIndex={-1}
    className={'ed-popup '+(className??'')} style={{ ...position, transformOrigin: popOrigin }} onKeyDown={event=>{
      if(!menu||!['ArrowDown','ArrowUp','Home','End'].includes(event.key)||event.target instanceof HTMLInputElement)return
      const items=Array.from(root.current!.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled),button[role="menuitemcheckbox"]:not(:disabled)'))
        .filter(item=>item.getClientRects().length)
      if(!items.length)return
      event.preventDefault();event.stopPropagation()
      const current=items.indexOf(document.activeElement as HTMLButtonElement)
      const index=event.key==='Home'?0:event.key==='End'?items.length-1:
        (current<0?(event.key==='ArrowDown'?0:items.length-1):(current+(event.key==='ArrowDown'?1:-1)+items.length)%items.length)
      items[index].focus()
    }}>{children}</div>,document.body)
}

export type MenuAction = {label:string; run:()=>void; shortcut?:string; disabled?:boolean; checked?:boolean; danger?:boolean}
export function ContextMenu({anchor,label,close,groups,children,footer}:{
  anchor:PopupAnchor; label:string; close:()=>void; groups:MenuAction[][]; children?:ReactNode; footer?:ReactNode
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const glideRef = useRef<HTMLSpanElement>(null)
  const placedGlide = useRef(false)
  const moveGlide = (target: HTMLElement | null) => {
    const glide = glideRef.current, body = bodyRef.current
    if (!glide || !body) return
    if (!target) {
      glide.style.opacity = '0'
      placedGlide.current = false
      return
    }
    const bRect = body.getBoundingClientRect()
    const tRect = target.getBoundingClientRect()
    if (!placedGlide.current) glide.style.transition = 'none'
    glide.style.transform = `translateY(${tRect.top - bRect.top}px)`
    glide.style.height = `${tRect.height}px`
    glide.style.opacity = '1'
    if (!placedGlide.current) {
      void glide.offsetHeight
      glide.style.transition = ''
      placedGlide.current = true
    }
  }
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const checkedEl = body.querySelector<HTMLElement>('button[aria-checked="true"]:not(:disabled)')
    if (checkedEl) moveGlide(checkedEl)
  }, [])
  return <Popup anchor={anchor} close={close} label={label} className="ed-context-menu" menu>
    <div ref={bodyRef} className="ed-context-menu-body" onPointerLeave={() => moveGlide(null)}>
      <span ref={glideRef} className="fl-select-glide ed-menu-glide" aria-hidden="true" />
      {children}
      {groups.map((actions,i)=><div role="group" className="ed-menu-group" key={i}>
        {actions.map(({label,run,shortcut,disabled,checked,danger})=><button key={label} type="button"
          role={checked===undefined?'menuitem':'menuitemcheckbox'} aria-checked={checked}
          className={danger?'ed-menu-danger':undefined} disabled={disabled}
          onPointerEnter={(e) => { if (!disabled) moveGlide(e.currentTarget) }}
          onFocus={(e) => { if (!disabled) moveGlide(e.currentTarget) }}
          onClick={()=>{close();run()}}>
          <span className="ed-menu-label">{label}</span>
          <span className="ed-menu-end">
            {shortcut && <kbd>{shortcut}</kbd>}
            {checked && (
              <svg className="fl-select-opt-check" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5 6.5 11.5 12.8 4.8" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </span>
        </button>)}
      </div>)}
      {footer}
    </div>
  </Popup>
}
export function ShortcutHelp({anchor,close,bindings,onChange}:{anchor:PopupAnchor;close:()=>void;
  bindings:EditorKeyBindings;onChange:(key:string,chord?:string)=>void}) {
  const [custom,setCustom]=useState(false),[issue,setIssue]=useState('')
  return <Popup anchor={anchor} close={close} label="快捷键速查" className="ed-shortcut-help">
    <div className="ed-property-title"><strong className="ed-help-title">快捷键</strong>
      <button type="button" className="btn-secondary" aria-pressed={custom}
        onClick={()=>{setIssue('');setCustom(!custom)}}>{custom?'速查':'自定义'}</button>
    </div>
    {custom?<div className="ed-key-fields">
      {Object.entries(rebindable).map(([key,name])=><label key={key}>{name}
        <input type="text" className="text-input" aria-label={name+'快捷键'} readOnly value={bindings[key]||key}
          onKeyDown={event=>{
            if(['Escape','Tab'].includes(event.key))return
            event.preventDefault()
            event.stopPropagation()
            if(['Control','Shift','Alt','Meta'].includes(event.key))return
            if(event.key==='Backspace'||event.key==='Delete'){onChange(key);setIssue('');return}
            const chord=editorChord(event)
            if(chord===key){onChange(key);setIssue('');return}
            if(!/^(?:Ctrl\+)?(?:Shift\+)?[A-Z]$/.test(chord) || reservedEditorKeys.has(chord)
              || Object.entries(bindings).some(([other,value])=>other!==key&&value===chord)){
              setIssue('该键组合已占用或保留')
              return
            }
            onChange(key,chord);setIssue('')
          }}/>
        <button type="button" className="btn-secondary" disabled={!bindings[key]} aria-label={'重置'+name+'快捷键'}
          onClick={()=>{onChange(key);setIssue('')}}>重置</button>
      </label>)}
      {issue&&<span role="status">{issue}</span>}
    </div>:<div className="ed-shortcut-columns">{shortcuts.map(({title,rows})=><section key={title}>
      <h3>{title}</h3><dl>{rows.map(([action,...chords])=><div key={action}><dt>{action}</dt>
        <dd><kbd>{chords.map(key=>bindings[key]||key).join(' / ')}</kbd></dd>
      </div>)}</dl>
    </section>)}</div>}
  </Popup>
}

export type HandleSize = 'compact' | 'standard' | 'large'
export type HandlePrefs = {
  size: HandleSize
  opacity: number
  fadeOnDrag: boolean
}
export const DEFAULT_HANDLE_PREFS: HandlePrefs = {
  size: 'standard',
  opacity: 0.8,
  fadeOnDrag: true,
}
export function normalizeHandlePrefs(raw: unknown): HandlePrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_HANDLE_PREFS }
  const obj = raw as Record<string, unknown>
  const size: HandleSize = obj.size === 'compact' || obj.size === 'standard' || obj.size === 'large'
    ? obj.size
    : DEFAULT_HANDLE_PREFS.size
  const opacity = typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
    ? clamp(Math.round(obj.opacity * 100) / 100, 0.15, 1)
    : DEFAULT_HANDLE_PREFS.opacity
  const fadeOnDrag = typeof obj.fadeOnDrag === 'boolean' ? obj.fadeOnDrag : DEFAULT_HANDLE_PREFS.fadeOnDrag
  return { size, opacity, fadeOnDrag }
}
const HANDLE_SIZE_OPTIONS: { value: HandleSize; label: string }[] = [
  { value: 'compact', label: '精巧' },
  { value: 'standard', label: '标准' },
  { value: 'large', label: '醒目' },
]
export function HandleStylePopover({
  anchor,
  close,
  hidden,
  onToggleHidden,
  prefs,
  onChange,
}: {
  anchor: PopupAnchor
  close: () => void
  hidden: boolean
  onToggleHidden: (hidden: boolean) => void
  prefs: HandlePrefs
  onChange: (next: HandlePrefs) => void
}) {
  const pct = Math.round(prefs.opacity * 100)
  const isDefault =
    !hidden &&
    prefs.size === DEFAULT_HANDLE_PREFS.size &&
    pct === Math.round(DEFAULT_HANDLE_PREFS.opacity * 100) &&
    prefs.fadeOnDrag === DEFAULT_HANDLE_PREFS.fadeOnDrag
  return (
    <Popup anchor={anchor} close={close} label="选框手柄外观" className="ed-handle-popover">
      <div className="ed-property-title">
        <strong className="ed-help-title">选框手柄</strong>
        <button
          type="button"
          className="btn-secondary"
          disabled={isDefault}
          onClick={() => {
            onToggleHidden(false)
            onChange({ ...DEFAULT_HANDLE_PREFS })
          }}
        >
          恢复默认
        </button>
      </div>
      <div className="ed-handle-pop-body">
        <div className="ed-handle-pop-row">
          <span>显示选框与控制点</span>
          <Switch checked={!hidden} onChange={(checked) => onToggleHidden(!checked)} label="显示选框与控制点" />
        </div>
        <fieldset className="ed-handle-pop-fieldset" disabled={hidden}>
          <div className={'ed-handle-pop-group' + (hidden ? ' is-disabled' : '')}>
            <div className="ed-handle-pop-label">
              <span>控制点大小</span>
            </div>
            <Seg
              label="控制点大小"
              value={prefs.size}
              options={HANDLE_SIZE_OPTIONS}
              onChange={(size) => onChange({ ...prefs, size })}
            />
          </div>
          <div className={'ed-handle-pop-group' + (hidden ? ' is-disabled' : '')}>
            <div className="ed-handle-pop-label">
              <span>手柄透明度</span>
              <span className="ed-handle-pop-val">
                {pct}%
                <SliderReset
                  dirty={pct !== Math.round(DEFAULT_HANDLE_PREFS.opacity * 100)}
                  disabled={hidden}
                  label="重置手柄透明度"
                  onReset={() => onChange({ ...prefs, opacity: DEFAULT_HANDLE_PREFS.opacity })}
                />
              </span>
            </div>
            <Range
              min={15}
              max={100}
              step={5}
              value={pct}
              disabled={hidden}
              aria-label="手柄透明度"
              onChange={(e) => onChange({ ...prefs, opacity: clamp(Number(e.target.value) / 100, 0.15, 1) })}
            />
          </div>
          <div className={'ed-handle-pop-row' + (hidden ? ' is-disabled' : '')}>
            <div className="ed-handle-pop-copy">
              <span>拖动对齐时自动淡出</span>
              <small>缩放或旋转期间临时淡化，便于看清边角</small>
            </div>
            <Switch
              checked={prefs.fadeOnDrag}
              disabled={hidden}
              onChange={(fadeOnDrag) => onChange({ ...prefs, fadeOnDrag })}
              label="拖动对齐时自动淡出"
            />
          </div>
        </fieldset>
      </div>
    </Popup>
  )
}

export function EditorDock({tool,setTool,views,help,bindings}:{tool:Tool;setTool:(tool:Tool)=>void;views:ReactNode;help:ReactNode;
  bindings:EditorKeyBindings}) {
  const icons=(Object.keys(tools) as Tool[]).map(value=>{
    const [name,key,path]=tools[value]
    return {value,title:name+' · '+(bindings[key]||key),label:<><ToolGlyph path={path}/><span className="ed-accessible-label">{name}</span></>}
  })
  return <div className="ed-dock" aria-label="画布工具">
    <Seg label="工具模式" value={tool} options={icons} onChange={setTool} />
    <div className="ed-dock-views">{views}</div><div className="ed-dock-views">{help}</div>
  </div>
}

export type Palette = {title:string;colors:string[];selection?:boolean}
export function PaletteSwatches({palettes,apply,replace,setReplace}:{
  palettes:Palette[];apply:(value:RGB)=>void;replace?:string|null;setReplace?:(color:string|null)=>void
}) {
  return <div className="ed-palette-list">{palettes.filter(p=>p.colors.length).map(p=>
    <div className="ed-palette-row" key={p.title}>
      <span>{p.title}</span>
      <div className="ed-palette-swatches">{p.colors.map(hex=>
        <button type="button" key={hex} data-tooltip={hex} aria-label={p.title+' '+hex}
          aria-pressed={p.selection?replace===hex:undefined} style={{background:hex}}
          onClick={()=>p.selection?setReplace?.(replace===hex?null:hex):apply(rgbHex(hex))}/>)}</div>
    </div>)}</div>
}
export function HsvControls({value,apply,onPreview,disabled}:{value:RGB;apply:(value:RGB)=>void;onPreview?:(value:RGB|null)=>void;disabled:boolean}) {
  const previewListener=useRef(onPreview)
  previewListener.current=onPreview
  useLayoutEffect(()=>()=>previewListener.current?.(null),[])
  const [draft,setDraft]=useState<number[]|null>(null)
  const pending=useRef<number[]|null>(null)
  const rangeScrub=useRef(false)
  const actual=rgbHsv(value)
  const hue=useRef(actual[0])
  const chosen=useRef<{hex:string;hsv:number[]}|null>(null)
  const lastChoice=chosen.current?.hex===colorHex(value)?chosen.current.hsv:null
  if(actual[1]>0&&!draft&&!lastChoice)hue.current=actual[0]
  if(!lastChoice&&!draft)chosen.current=null
  const hsv=draft??lastChoice??[hue.current,actual[1],actual[2]]
  function preview(next:number[]|null, notify=true) {
    pending.current=next
    setDraft(next)
    if(notify) onPreview?.(next ? hsvRgb(next) : null)
  }
  function sv(event:PointerEvent<HTMLElement>) {
    const rect=event.currentTarget.getBoundingClientRect()
    return [hsv[0],clamp((event.clientX-rect.x)/rect.width),1-clamp((event.clientY-rect.y)/rect.height)]
  }
  function ring(event:PointerEvent<HTMLElement>) {
    const rect=event.currentTarget.getBoundingClientRect()
    const x=event.clientX-rect.left-rect.width/2, y=event.clientY-rect.top-rect.height/2
    return x===0&&y===0?hsv:[(Math.atan2(x,-y)/(2*Math.PI)+1)%1,hsv[1],hsv[2]]
  }
  function commit(next:number[]) {
    preview(null, false)
    hue.current=next[0]
    const rgb=hsvRgb(next)
    chosen.current={hex:colorHex(rgb),hsv:next}
    apply(rgb)
  }
  function setValue(i:number,n:number){
    const next=[...hsv];next[i]=n
    if(rangeScrub.current)preview(next)
    else commit(next)
  }
  function colorDrag(sample:(event:PointerEvent<HTMLElement>)=>number[], hit?:(event:PointerEvent<HTMLElement>)=>boolean) {
    return {
      onPointerDown:(e:PointerEvent<HTMLElement>)=>{
        if(e.button!==0||!e.isPrimary||hit&&!hit(e))return
        e.currentTarget.setPointerCapture(e.pointerId);preview(sample(e))
      },
      onPointerMove:(e:PointerEvent<HTMLElement>)=>{
        if(e.currentTarget.hasPointerCapture(e.pointerId))preview(sample(e))
      },
      onPointerUp:(e:PointerEvent<HTMLElement>)=>{
        if(e.currentTarget.hasPointerCapture(e.pointerId))commit(sample(e))
      },
      onPointerCancel:()=>preview(null),
      onLostPointerCapture:()=>preview(null),
    }
  }
  const angle=2*Math.PI*hsv[0]
  return <fieldset className="ed-hsv-controls" disabled={disabled}>
    <div className="ed-hsv-wheel">
      <button type="button" className="ed-hsv-ring" role="slider" aria-label="色相环"
        aria-valuemin={0} aria-valuemax={359} aria-valuenow={Math.round(hsv[0]*360)%360}
        {...colorDrag(ring,e=>{
          const rect=e.currentTarget.getBoundingClientRect()
          const distance=Math.hypot(e.clientX-rect.left-rect.width/2,e.clientY-rect.top-rect.height/2)/rect.width
          return distance>=.39&&distance<=.5
        })}
        onKeyDown={e=>{
          const direction=e.key==='ArrowRight'||e.key==='ArrowUp'?1:e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:0
          if(!direction&&e.key!=='Home'&&e.key!=='End')return
          e.preventDefault();e.stopPropagation()
          const degrees=e.key==='Home'?0:e.key==='End'?359:(Math.round(hsv[0]*360)+direction*(e.shiftKey?10:1)+360)%360
          setValue(0,degrees/360)
        }}>
        <i style={{left:(50+44.5*Math.sin(angle))+'%',top:(50-44.5*Math.cos(angle))+'%'}}/>
      </button>
      <button type="button" className="ed-hsv-square" aria-label="饱和度和明度色板"
      style={{backgroundColor:colorHex(hsvRgb([hsv[0],1,1]))}}
      {...colorDrag(sv)}
      onKeyDown={e=>{
        const delta:{[key:string]:[number,number]}={ArrowLeft:[-.02,0],ArrowRight:[.02,0],ArrowUp:[0,.02],ArrowDown:[0,-.02]}
        if(delta[e.key]){e.preventDefault();e.stopPropagation();commit([hsv[0],clamp(hsv[1]+delta[e.key][0]),clamp(hsv[2]+delta[e.key][1])])}
      }}>
      <i style={{left:(100*hsv[1])+'%',top:(100*(1-hsv[2]))+'%'}}/>
    </button>
    </div>
    {['色相','饱和度','明度'].map((label,i)=>{
      const def = i === 2 ? 1 : 0
      const scale=i===0?360:100
      const display=Math.min(i===0?359:100,Math.round(scale*hsv[i]))
      return <div className="ed-hsv-range" key={label}>
        <span>{label}</span><Range aria-label={label} min="0" max={i===0?359:100}
          value={display}
          onScrubStart={()=>{rangeScrub.current=true}}
          onScrubEnd={cancelled=>{
            rangeScrub.current=false
            if(!cancelled&&pending.current)commit(pending.current)
            else preview(null)
          }}
          onChange={e=>setValue(i,+e.target.value/scale)}/><span className="dot-num">{display}{i===0?'°':'%'}</span>
        <SliderReset dirty={Math.abs(hsv[i] - def) > 0.01} onReset={() => setValue(i, def)} />
      </div>
    })}
    <div className="fl-ed-actions">
      <button type="button" className="btn-secondary" onClick={()=>setValue(2,clamp(hsv[2]+.05))}>变亮 5%</button>
      <button type="button" className="btn-secondary" onClick={()=>setValue(2,clamp(hsv[2]-.05))}>变暗 5%</button>
    </div>
  </fieldset>
}
export type EditorPicker = {anchor:PopupAnchor;pinned:boolean;document:string|null;boundary:HTMLElement|null;mode:'layer'|'pen'}
export function EditorColorPicker({picker,setPicker,label,target,value,apply,onPreview,disabled}:{
  picker:EditorPicker;setPicker:(next:EditorPicker|null)=>void;label:string;target:string;
  value:RGB;apply:(value:RGB)=>void;onPreview?:(value:RGB|null)=>void;disabled:boolean
}) {
  const drag=useRef<{x:number;y:number}|null>(null)
  return <Popup anchor={picker.anchor} close={()=>setPicker(null)} pinned={picker.pinned}
    boundary={picker.boundary}
    label="HSV 拾色器" className="ed-hsv-popup">
    <div className="ed-hsv-head">
      <span className="ctrl-label ed-hsv-grip" data-tooltip="拖动调色板"
        onPointerDown={e=>{
          if(e.button!==0||!e.isPrimary)return
          const rect=e.currentTarget.closest('.ed-popup')!.getBoundingClientRect()
          drag.current={x:e.clientX-rect.left,y:e.clientY-rect.top}
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={e=>{
          if(!drag.current||!e.currentTarget.hasPointerCapture(e.pointerId))return
          setPicker({...picker,anchor:{x:e.clientX-drag.current.x,y:e.clientY-drag.current.y,trigger:picker.anchor.trigger}})
        }}
        onLostPointerCapture={()=>{drag.current=null}}>{label}</span>
      <button type="button" className="ed-icon-action" aria-label="固定调色板" aria-pressed={picker.pinned}
        data-tooltip={picker.pinned?'取消固定':'固定调色板'} onClick={()=>setPicker({...picker,pinned:!picker.pinned})}>
        <ToolGlyph path="m14 3 7 7-3 1-3 4v3l-2 2-9-9 2-2h3l4-3 1-3ZM8.5 15.5 3 21"/>
      </button>
      <button type="button" className="ed-icon-action" aria-label="关闭调色板" data-tooltip="关闭调色板" onClick={()=>setPicker(null)}>
        <ToolGlyph path="m6 6 12 12M18 6 6 18"/>
      </button>
    </div>
    <HsvControls key={target+'/'+disabled} value={value} apply={apply} onPreview={onPreview} disabled={disabled}/>
  </Popup>
}
export function ColorPanel({value,apply,palettes,replace,setReplace,screen,opacity,pickerOpen,togglePicker}:{
  value:RGB;apply:(value:RGB)=>void;palettes:Palette[];replace:string|null
  setReplace?:(color:string|null)=>void;screen:()=>void;opacity?:number;
  pickerOpen:boolean;togglePicker:(trigger:HTMLButtonElement)=>void
}) {
  const hex=colorHex(value).toUpperCase()
  const [hexDraft,setHexDraft]=useState<string|null>(null)
  const [invalidHex,setInvalidHex]=useState(false)
  const [showPalettes,setShowPalettes]=useState(true)
  function applyHex(){
    const raw=hexDraft?.trim().replace(/^#/,'')
    if(raw===undefined)return
    if(!/^(?:[\da-f]{3}|[\da-f]{6})$/i.test(raw)){setInvalidHex(true);return}
    const expanded=raw.length===3?[...raw].map(c=>c+c).join(''):raw
    setHexDraft(null);setInvalidHex(false);apply(rgbHex('#'+expanded))
  }
  async function copyHex(){
    try {await navigator.clipboard.writeText(hex)} catch {
      const field=document.createElement('textarea')
      field.value=hex;field.style.position='fixed';field.style.opacity='0'
      document.body.append(field);field.select()
      try {document.execCommand('copy')} finally {field.remove()}
    }
  }
  return <div className="ed-palette">
    <div className={(opacity===undefined?"ed-hex-row ed-hex-pen":"ed-hex-row")+(palettes.some(p=>p.colors.length>0)?' has-palette-toggle':'')}>
      <button type="button" className="ed-hex-preview" style={{background:hex}}
        aria-label="HSV 拾色器" data-tooltip="HSV 拾色器" aria-haspopup="dialog" aria-expanded={pickerOpen}
        onClick={e=>togglePicker(e.currentTarget)}/>
      <div className="ed-hex-field">
        <input className="text-input ed-hex-input" aria-label="Hex 色号" value={hexDraft??hex}
          autoComplete="off" spellCheck={false} aria-invalid={invalidHex}
          onChange={e=>{setHexDraft(e.target.value);setInvalidHex(false)}}
          onBlur={()=>{
            const raw=hexDraft?.trim().replace(/^#/,'')
            if(raw!==undefined && /^(?:[\da-f]{3}|[\da-f]{6})$/i.test(raw)) applyHex()
            else { setHexDraft(null); setInvalidHex(false) }
          }}
          onKeyDown={e=>{
            if(e.key==='Enter'){e.preventDefault();applyHex()}
            if(e.key==='Escape'){setHexDraft(null);setInvalidHex(false)}
          }}/>
        <button type="button" className="ed-hex-copy" aria-label="复制 Hex 色号" data-tooltip="复制 Hex 色号" onClick={copyHex}>
          <ToolGlyph path="M8 8h12v12H8zM16 8V4H4v12h4"/>
        </button>
      </div>
      {opacity!==undefined&&<output aria-label="透明度百分比" className="dot-num">{Math.round(opacity/2.55)}%</output>}
      <button type="button" className="ed-icon-action" aria-label="屏幕吸管" data-tooltip="屏幕吸管" onClick={()=>screen()}>
        <ToolGlyph path={tools.sample[2]}/>
      </button>
      {palettes.some(p=>p.colors.length>0)&&<button type="button" className="ed-icon-action"
        aria-label={showPalettes?'收起快捷色卡':'展开快捷色卡'} aria-expanded={showPalettes}
        data-tooltip={showPalettes?'收起快捷色卡':'展开快捷色卡'} onClick={()=>setShowPalettes(value=>!value)}>
        <ToolGlyph path={showPalettes?'M5 15l7-7 7 7':'M5 9l7 7 7-7'}/>
      </button>}
    </div>
    <SmoothCollapse open={showPalettes}>
      {showPalettes&&<PaletteSwatches palettes={palettes} apply={apply} replace={replace} setReplace={setReplace}/>}
    </SmoothCollapse>
  </div>
}

export const pathContains=(p:Path,q:Path)=>p.length<=q.length&&p.every((v,i)=>q[i]===v)
export function visitLayers(nodes:Layer[], fn:(layer:Layer,path:Path)=>void, parent:Path=[]) {
  for(const [i,layer] of nodes.entries()){
    const path=[...parent,i]
    fn(layer,path)
    if(layer.type==='group') visitLayers(layer.children,fn,path)
  }
}
export function paletteOf(nodes:Layer[], selection?:Path[]) {
  const counts=new Map<string,number>()
  visitLayers(nodes,(layer,path)=>{
    if(layer.type==='group'||layer.is_mask||layer.alpha===0||selection&&!selection.some(s=>pathContains(s,path))) return
    const hex=colorHex(layer.color)
    counts.set(hex,(counts.get(hex)??0)+1)
  })
  return [...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])).map(([hex])=>hex)
}
export function visibleSelection(nodes:Layer[], paths:Path[], prefix:Path=[]):Layer[] {
  return nodes.map((node,i)=>{
    const p=[...prefix,i]
    if(paths.some(q=>pathContains(q,p))) return node
    if(node.type==='group'&&paths.some(q=>pathContains(p,q)))
      return {...node,children:visibleSelection(node.children,paths,p)}
    return {...node,hidden:true}
  })
}
export type DropMode='inside'|'above'|'below'
export function relocateLayers(nodes:Layer[], sources:Path[], target:Path|null, mode:DropMode):Path[] {
  if(!sources.length||target&&sources.some(source=>pathContains(source,target)))return []
  const destination=target?lookup(nodes,target):undefined
  if(target&&!destination)return []
  const parentPath=mode==='inside'&&destination?.type==='group'?target!:target?.slice(0,-1)??[]
  const targetList=parentPath.length?lookup(nodes,parentPath)?.children as Layer[]|undefined:nodes
  if(!targetList)return []
  const wanted=new Set(sources.map(path=>path.join('.')))
  const moves:{node:Layer;from:Layer[];pose:DOMMatrix}[]=[]
  visitLayers(nodes,(node,path)=>{
    if(wanted.has(path.join('.')))moves.push({node,from:siblings(nodes,path),pose:parentMatrix(nodes,path).multiply(localMatrix(node))})
  })
  if(moves.length!==sources.length||moves.some(({node})=>node.root))return []
  const inverse=parentMatrix(nodes,[...parentPath,0]).inverse()
  for(const move of moves)if(move.from!==targetList&&!setLocalMatrix(move.node,inverse.multiply(move.pose)))return []
  const lists=new Set([targetList,...moves.map(move=>move.from)])
  const before=new Map([...lists].map(list=>[list,[...list]]))
  for(const {node,from} of moves)from.splice(from.indexOf(node),1)
  const index=mode==='inside'||!destination?targetList.length:targetList.indexOf(destination)+(mode==='above'?1:0)
  targetList.splice(index,0,...moves.map(move=>move.node))
  if([...lists].every(list=>list.length===before.get(list)!.length&&list.every((node,i)=>node===before.get(list)![i])))return []
  for(const list of lists)reindex(list)
  const moved=new Set(moves.map(move=>move.node)),found:Path[]=[]
  visitLayers(nodes,(node,path)=>{if(moved.has(node))found.push(path)})
  return found.reverse()
}
export function copyTransformTargets(layers:Layer[], paths:Path[], deep:boolean):Layer[] {
  const result=layers.slice()
  const branches=new Map<number,Path[]>()
  for(const [index,...rest] of paths) {
    const branch=branches.get(index)
    if(branch)branch.push(rest)
    else branches.set(index,[rest])
  }
  for(const [index,branch] of branches) {
    const layer=layers[index]
    if(branch.some(path=>!path.length))result[index]=deep&&layer.type==='group'?structuredClone(layer):{...layer}
    else result[index]={...layer,children:copyTransformTargets(layer.children,branch,deep)}
  }
  return result
}
export function snapGuides(box:Box, candidates:{x:number[];y:number[]}, dx:number,dy:number,tolerance:Point) {
  function snap(edges:number[], targets:number[], offset:number, limit:number) {
    let correction=0, guide:number|undefined, best=limit
    for (const edge of edges) {
      const aim=edge+offset
      let lo=0, hi=targets.length
      while(lo<hi) {const mid=(lo+hi)>>>1;if(targets[mid]<aim)lo=mid+1;else hi=mid}
      for(const i of [lo-1,lo]) {
        const distance=targets[i]-aim
        if(Math.abs(distance)<best){best=Math.abs(distance);correction=distance;guide=targets[i]}
      }
    }
    return {offset:offset+correction,guide}
  }
  const x=snap([box[0],(box[0]+box[2])/2,box[2]],candidates.x,dx,tolerance.x)
  const y=snap([box[1],(box[1]+box[3])/2,box[3]],candidates.y,dy,tolerance.y)
  return {dx:x.offset,dy:y.offset,x:x.guide,y:y.guide}
}
