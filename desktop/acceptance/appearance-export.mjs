// Mount the real Delivery page and route its desktop transport to the isolated live HTTP service.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate'

const [base, id, dataRoot, out] = process.argv.slice(2)
assert.equal(new URL(base).hostname, '127.0.0.1')
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const project = await (await fetch(base + '/projects/' + id)).json()
const side = Object.keys(project.faces).find(s => project.faces[s].accepted)
const source = unzipSync(await fs.readFile(path.join(out, 'lightbar-project.zip')))
const whole = JSON.parse(strFromU8(source['project-placement.json']))
const component = JSON.parse(strFromU8(source[whole.faces[side].placement]))
const actualPicture = source[component.preview.path]
const selectedJob = 'a'.repeat(32), split = 'c'.repeat(64)
const splitFixture = {
  project: id, split, vehicle_ordinal: project.vehicle.ordinal, kit:'stock', appearance:project.vehicle.appearance,
  assembly: component.assembly, face: side, lookup_sha256: component.vehicle_surface.lookup_sha256,
  vehicle_surface: { status:'projected', working_input_projected:true, note:'分区输入已裁切，游戏内需复核摆位。' },
  sections: {Top:{job:selectedJob, preview:'section-Top.png'},Glass_Top:{job:'b'.repeat(32),preview:'section-Glass_Top.png'}},
}
const fixtureFiles = {
  'placement.json':strToU8(JSON.stringify(splitFixture)), 'section-Top.png':actualPicture,
  'section-Glass_Top.png':source[component.vehicle_surface.mask], 'preview.png':source[component.vehicle_surface.mask],
}
for (const name of ['C_group','header','thumb.webp']) {
  fixtureFiles['groups/Top/'+name] = source[component.game_group.folder+'/'+name]
}
let splitZip = zipSync(fixtureFiles)
const transform = await build({absWorkingDir:desktop,stdin:{resolveDir:desktop,loader:'tsx',contents:`
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { Delivery } from './src/Export'
  import { prepareExport } from './src/deliveryPack'
  window.mount = () => createRoot(document.getElementById('root')).render(<Delivery/>)
  window.checkSplit = async (row,p) => {
    const r = await prepareExport([row],p,false,'part',3000,()=>{})
    return {zip: Array.from(r.zip),notes:r.notes}
  }
`}, write:false,bundle:true,format:'iife',jsx:'automatic',loader:{'.css':'empty'},
  plugins:[{name:'isolated-app-state',setup(p){
    p.onResolve({filter:/^\.\/store$/},args=>args.importer.endsWith('Export.tsx')?{path:'test-store',namespace:'fixture'}:undefined)
    p.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const useApp = () => window.caseApp'}))
  }}]})
let lastSaved, lastReceipt
const errors=[], calls=[]
const browser = await chromium.launch({channel:'msedge',headless:true})
try {
  const page = await browser.newPage({viewport:{width:1400,height:900},reducedMotion:'reduce'})
  page.on('pageerror',err=>errors.push(String(err)))
  await page.route('http://formloom.test/', route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><div id="root"></div></body></html>'}))
  await page.exposeFunction('invokeIsolated',async(cmd,args)=>{
    if(cmd==='http_json'||cmd==='http_binary'){
      calls.push(args.path)
      if(args.path==='/fixture/split.zip') return {status:200,dataBase64:Buffer.from(splitZip).toString('base64'),contentType:'application/zip'}
      if(args.path.endsWith('/paint-recipe')) return {status:200,body:{colors:[]}}
      const r=await fetch(base+args.path,{method:args.method,headers:{'Content-Type':'application/json'},
                                         body:args.method==='POST'?JSON.stringify(args.body):undefined})
      if(cmd==='http_binary') return {status:r.status,contentType:r.headers.get('Content-Type'),dataBase64:Buffer.from(await r.arrayBuffer()).toString('base64')}
      const body=await r.json()
      if(args.path.endsWith('/export') && r.ok) lastReceipt=body
      return {status:r.status,body}
    }
    if(cmd==='read_export_bundle'){
      assert.equal(args.folder,lastReceipt.folder)
      assert(path.resolve(args.folder).startsWith(path.resolve(dataRoot)+path.sep))
      const files={}
      for(const n of [...Object.keys(lastReceipt.files),lastReceipt.manifest]) files[n]=await fs.readFile(path.join(args.folder,n))
      return Buffer.from(zipSync(files)).toString('base64')
    }
    if(cmd==='save_file'){lastSaved=Buffer.from(args.dataBase64,'base64');return path.join(out,'05-window-save.zip')}
    throw Error('Unexpected host call '+cmd)
  })
  await page.goto('http://formloom.test/')
  await page.evaluate(p=>{
    window.__TAURI_INTERNALS__={invoke:(cmd,args)=>window.invokeIsolated(cmd,args)}
    window.caseApp={project:p,settings:{safeLimit:3000},items:[],page:'05',setProject:()=>{},notify:()=>{},go:()=>{}}
  },project)
  const dist=path.join(desktop,'dist/assets')
  const css=(await fs.readdir(dist)).find(n=>/^index-.*\.css$/.test(n))
  await page.addStyleTag({content:await fs.readFile(path.join(dist,css),'utf8')})
  await page.addScriptTag({content:transform.outputFiles[0].text})
  await page.evaluate(()=>window.mount())
  await page.locator('.exp-thumb img').waitFor()
  await page.getByRole('button',{name:'导出所选内容'}).click()
  await page.locator('.section-meta[role="status"]').waitFor()
  assert(lastSaved)
  const actual=unzipSync(lastSaved)
  const placed=JSON.parse(strFromU8(actual[lastReceipt.faces[side].placement]))
  assert.deepEqual(placed.assembly,component.assembly)
  assert(actual[placed.preview.path] && actual[placed.vehicle_surface.mask])
  await fs.writeFile(path.join(out,'05-window-save.zip'),lastSaved)
  for(const theme of ['light','dark']){
    await page.evaluate(t=>document.documentElement.dataset.theme=t,theme)
    await page.screenshot({path:path.join(out,'05-'+theme+'.png')})
  }
  const row={id:'fixture',project:id,side,layers:977,label:'分区样本',kind:'face',download:'/fixture/split.zip',
             meta:{splitId:split,section:'Top',jobs:{Top:selectedJob}}}
  const section=await page.evaluate(([row,p])=>window.checkSplit(row,p),[row,project])
  const sectionBytes=Uint8Array.from(section.zip)
  const files=unzipSync(sectionBytes), record=JSON.parse(strFromU8(files['placement.json']))
  assert.deepEqual(record.assembly,component.assembly)
  assert.deepEqual(record.appearance,project.vehicle.appearance)
  assert.equal(record.lookup_sha256,component.vehicle_surface.lookup_sha256)
  assert.deepEqual(files[record.preview],actualPicture)
  assert.equal(record.vehicle_surface.working_input_projected,true)
  assert.equal(files['section-Glass_Top.png'],undefined)
  await fs.writeFile(path.join(out,'05-section-fixture.zip'),sectionBytes)
  splitFixture.appearance={upgrades:{'36':123}}
  Object.assign(fixtureFiles,{'placement.json':strToU8(JSON.stringify(splitFixture))})
  splitZip=zipSync(fixtureFiles)
  // Stale vehicle identity on a selected cached card must not be published.
  const stale=await page.evaluate(async ([row,p])=>{
    try {await window.checkSplit(row,p);return false}
    catch(e){return String(e).includes('其他车壳')}
  },[row,project])
  assert(stale)
  assert.equal(errors.length,0,errors.join('\n'))
  assert(calls.some(p=>p.includes('/delivery-preview?')))
  await fs.writeFile(path.join(out,'desktop.json'),JSON.stringify({calls,errors,section_fixture:true,
    ordinary_real_http:true,window_save_bytes:lastSaved.length,split_wrong_identity_blocked:stale},null,2))
} finally {
  await browser.close()
}
