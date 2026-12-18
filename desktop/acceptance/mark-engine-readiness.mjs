// Run from desktop with node acceptance/mark-engine-readiness.mjs [optional-screenshot-directory].
// Bundle the current React page. All service, font and file-picker requests stay in memory.
import assert from 'node:assert/strict'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const cwd = fileURLToPath(new URL('../src/', import.meta.url))
const screenshots = process.argv[2]
if (screenshots) await mkdir(screenshots, {recursive:true})
const bundle = await build({
  absWorkingDir:cwd, bundle:true, write:false, outdir:cwd, jsx:'automatic',
  loader:{'.ttf':'file','.woff2':'file'}, define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{
    name:'isolated-marks',
    setup(builder) {
      builder.onResolve({filter:/^\.\.?\/(api|store)$/}, ({path}) => ({
        path:path.split('/').pop(), namespace:'fixture',
      }))
      builder.onLoad({filter:/.*/,namespace:'fixture'}, ({path}) => ({
        resolveDir:cwd, contents:path === 'store' ? `
          export const useApp = () => window.ctx, persist = () => {}, recall = (_, value) => value
        ` : `
          export * from './api.ts'
          export const api = (...args) => window.request(...args)
          export const bytes = async () => Uint8Array.from(atob(window.png), c => c.charCodeAt(0))
          export const pickFile = async kind => kind === 'font' ? 'Test.ttf' : 'Example.png'
          export const readPickedFile = async path => path === 'Test.ttf'
            ? new Uint8Array(await (await fetch('/fixture-font')).arrayBuffer()) : bytes()
          export const importPng = async () => window.request('/assets', {source:'png'})
        `,
      }))
    },
  }],
  stdin:{resolveDir:cwd,loader:'tsx',contents:`
    import './releaseFonts.css'
    import './design/reference.css'
    import './motion/tokens.css'
    import './motion/primitives.css'
    import './desktop.css'
    import {createRoot} from 'react-dom/client'
    import {Marks} from './Marks'
    const root = createRoot(document.getElementById('page-m04'))
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 320
    canvas.getContext('2d').fillRect(200,60,180,160)
    window.png = canvas.toDataURL().split(',')[1]
    window.calls = []
    window.request = async (path,body) => {
      window.calls.push({path,body})
      if(path.endsWith('/accounts')) return [{account:'A',label:'演示库',local_available:true}]
      if(path==='/assets') return {asset_id:'art'}
      if(path==='/assets/art/prepare') return {id:'revision'}
      if(path==='/module-c/native-text/preview') {
        if(body.text==='WAIT') return new Promise(resolve => { window.finishPreview = resolve })
        if(body.text==='ERR') throw Error('preview unavailable')
        if(body.text==='BAD') return {available:'false'}
        return body.text==='R7' ? {available:true,png_base64:window.png} : {available:false,missing:[body.text]}
      }
      if(path.endsWith('/jobs')) return {id:'new',status:'queued'}
      return {}
    }
    let key=0
    window.show = (worker=false,row=null) => {
      window.ctx = {
        page:'04',settings:{safeLimit:3000},project:{id:'one'},items:[],visibleMark:{current:''},
        notify:msg=>{throw Error(msg)},trackJob:()=>{},
        caps:{engine:{profile:'vulkan',backend:'none'},module_c:{available:worker,routes:worker?['auto','cpu']:[],native_text:true,
          ...(worker?{budget:[3,3000]}:{})}},
        jobs:row?[{id:'job',kind:'mark',row:{id:'job',uiProject:'one',label:'R7',
          status:'complete',package_status:'exported',progress:{stage:'complete',route:null},
          result:{layers:59},...row}}]:[],
      }
      root.render(<Marks key={++key} queueSelection={null}/>)
    }
    window.show()
  `},
})
const files = new Map(bundle.outputFiles.map(file=>[basename(file.path),file]))
const browser = await chromium.launch({channel:'msedge',headless:true})
try {
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  const errors = []
  page.on('pageerror',err=>{errors.push(String(err));console.error(err)})
  page.setDefaultTimeout(6000)
  await page.route('**/*',async route=>{
    const path = new URL(route.request().url()).pathname
    if(path==='/isolated') return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html data-theme="light"><meta charset="utf-8"><body><div id="root"><div class="page active" id="page-m04"></div></div></body></html>'})
    const file = path==='/fixture-font' ? bundle.outputFiles.find(f=>f.path.includes('FormloomNdot')) : files.get(basename(path))
    if(!file) return route.abort()
    return route.fulfill({contentType:file.path.endsWith('.ttf')?'font/ttf':'font/woff2',body:Buffer.from(file.contents)})
  })
  await page.goto('http://localhost/isolated')
  await page.addStyleTag({content:files.get('stdin.css').text})
  await page.addScriptTag({content:files.get('stdin.js').text})
  const button = name => page.getByRole('button',{name,exact:true})
  const generate = button('开始生成')
  const input = page.getByRole('textbox',{name:'字标文字'})
  const check = async (disabled,why) => assert.equal(await generate.isDisabled(),disabled,why)
  const submissions = () => page.evaluate(()=>window.calls.filter(c=>c.path.endsWith('/jobs')))
  const preview = page.getByRole('img',{name:'游戏原生字形预览'})
  await button('键盘打字').click()
  await check(true,'empty input')
  await input.fill('R7')
  await preview.waitFor()
  await check(false,'native text without image worker or image budget')
  await generate.click()
  assert.deepEqual(await submissions(),[{path:'/module-c/native-text/jobs',body:{text:'R7'}}])
  await input.fill('WAIT')
  await page.waitForFunction(()=>!!window.finishPreview)
  await check(true,'pending glyph detection')
  await input.fill('中')
  await page.getByText('游戏字库缺字 · 字体拟合不可用',{exact:true}).waitFor()
  await page.evaluate(()=>window.finishPreview({available:true,png_base64:window.png}))
  await check(true,'missing glyph and stale successful check')
  await input.fill('ERR')
  await page.getByText('原生字形预览未能读取',{exact:true}).waitFor()
  await check(true,'preview failure')
  await input.fill('BAD')
  await page.waitForFunction(()=>window.calls.some(c=>c.body?.text==='BAD'))
  await check(true,'invalid preview flag')
  await input.fill('R7')
  await preview.waitFor()
  await button('导入字体 (.ttf/.otf)').click()
  await button('恢复游戏字形').waitFor()
  await check(true,'custom font requires image worker')
  await button('恢复游戏字形').click()
  await preview.waitFor()
  await button('选图拆字').click()
  await button('字块 1').waitFor()
  assert.equal(await button('字块 1').getAttribute('aria-pressed'),'true')
  await check(true,'poster tiles require image worker even with confirmed text')
  await button('图片直转').click()
  await button('移除图片').waitFor()
  await check(true,'imported image without worker')
  assert.equal((await submissions()).length,1)
  await page.evaluate(()=>window.show(true))
  await button('移除图片').waitFor({state:'detached'})
  await button('键盘打字').click()
  await input.fill('中')
  await page.getByText('游戏字库缺字 · 使用字体拟合',{exact:true}).waitFor()
  await generate.click()
  await page.waitForFunction(()=>window.calls.some(c=>c.path==='/module-c/jobs'))
  await input.fill('R7')
  await preview.waitFor()
  await button('导入字体 (.ttf/.otf)').click()
  await button('恢复游戏字形').waitFor()
  await generate.click()
  await page.waitForFunction(()=>window.calls.filter(c=>c.path==='/module-c/jobs').length===2)
  assert.deepEqual((await submissions()).slice(1).map(c=>[c.body.label,c.body.route]),[['中','auto'],['R7','auto']])
  console.log('PASS native, missing/pending/invalid/stale/failed preview, custom font, poster, image and CPU paths')
  const title = page.locator('.rb-thought-title')
  for(const [selected,label,reason] of [
    ['cpu','CPU','当前 Vulkan 不可用，使用 CPU'],
    ['vulkan','Vulkan','手动指定 Vulkan'],
    ['cuda','CUDA','历史 CUDA 任务'],
  ]) {
    const routing = {selected,requested:'auto',reason}
    await page.evaluate(data=>window.show(true,data),
      selected==='cuda' ? {result:{layers:59,routing}} : {routing})
    await page.getByText(reason,{exact:true}).waitFor()
    assert.equal(await title.textContent(),'Mark 2.1 · '+label+' 已完成')
    assert.ok(await button('Vulkan').isDisabled(),'a past result must not enable the GPU route')
    if(selected==='cpu') {
      for(const theme of ['light','dark']) {
        await page.evaluate(async theme=>{
          document.documentElement.dataset.theme = theme
          await document.fonts.ready
        },theme)
        for(const el of [title,page.getByText(reason,{exact:true})])
          assert.ok(await el.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'clipped text in '+theme)
        if(screenshots) await page.locator('.inspector').screenshot({path:join(screenshots,'04-'+theme+'.png')})
      }
    }
    await title.click()
    assert.equal(await page.locator('.rb-thought-step').first().locator('.rb-thought-step-detail').textContent(),label)
  }
  await page.evaluate(()=>window.show(false,{}))
  await page.getByText('Mark 2.1 · 已完成求解与回读',{exact:true}).waitFor()
  await page.evaluate(()=>window.show(false,{result:{origin:'native_text',glyph_count:2,layers:2}}))
  await page.getByText('游戏字形 · 已完成排版与回读',{exact:true}).waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS CPU fallback, Vulkan, CUDA history, missing route, native completion, light/dark layout')
} finally {
  await browser.close()
}
