// Real React components, isolated in-memory service. No native calls or user data.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const cwd = fileURLToPath(new URL('../src/', import.meta.url))
const bundle = await build({
  bundle: true, write: false, absWorkingDir: cwd, jsx: 'automatic', loader: { '.css': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'isolated-library',
    setup(builder) {
      builder.onResolve({ filter: /^\.\.?\/(api|store)$/ }, ({path}) => ({
        path: path.split('/').pop(), namespace: 'fixture',
      }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({path}) => ({
        resolveDir: cwd, contents: path === 'store' ? `
          export const useApp = () => window.ctx, persist = () => {}, recall = (_, value) => value
        ` : `
          export * from './api.ts'
          export const api = (...args) => window.request(...args)
          export const bytes = async () => Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c => c.charCodeAt(0))
        `,
      }))
    },
  }],
  stdin: { resolveDir: cwd, loader: 'tsx', contents: `
    import {createRoot} from 'react-dom/client'
    import {MarkLibrary} from './MarkLibrary'
    import {Marks} from './Marks'
    import {Editor} from './Editor'
    const root = createRoot(document.getElementById('root'))
    const noop = () => {}
    const accounts = ['A','B'].map(account => ({account, label:'库'+account, local_available:true}))
    const rows = ['Dual','Local','Game'].map((name,i) => ({
      name, slot:name, label:'', revision:name, in_game:i!==1, archived:i!==2, can_write:true,
    }))
    const doc = {id:'first', name:'First', source_kind:'vinyl_library', revision:1, views:{},
      binding:{name:'First',slot:'Dual',account:'A',in_game:true}, canvas:{width:320,height:320,
      center_x:0,center_y:0,world_width:256,world_height:256,renderer:'mesh'},
      layers: [0,1,2].map(z => ({z,type:101,x:0,y:0,sx:1,sy:1,alpha:255,color:[21,31,41]}))}
    window.calls = []
    window.request = async (path,body) => {
      if(body) window.calls.push({path,body})
      if(path.endsWith('/accounts')) return accounts
      if(path.endsWith('/groups')) return rows
      if(path.includes('/slots/')) return []
      if(path.endsWith('/folders')) return {folders:[]}
      if(path.startsWith('/editor/documents?')) return {items:[],total:0,next_before:null}
      if(path==='/editor/documents' || path.endsWith('/save-draft') || path.endsWith('/first')) return doc
      if(path==='/projects') return []
      return {}
    }
    window.ctx = { page:'library', side:'left', notify:noop, items:[], jobs:[], settings:{safeLimit:3000},
      caps:{module_c:{budget:[3,3000],available:true}}, visibleMark:{current:''},
      registerEditorSave:noop, registerEditorReload:noop, setEditorWorkspace:noop }
    window.show = (page,project='one') => {
      window.ctx = {...window.ctx,page,project:{id:project},jobs:[{id:project,kind:'mark',row:{
        uiProject:project,label:'Logo'+project,package_status:'exported',status:'complete',result:{layers:3}
      }}]}
      root.render(page==='library' ? <MarkLibrary/> : page==='04' ? <Marks queueSelection={null}/> : <Editor/>)
    }
    window.show('library')
  ` },
})
const browser = await chromium.launch({channel:'msedge',headless:true})
try {
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  const errors = []
  page.on('pageerror', error => { errors.push(String(error)); console.error(error) })
  page.setDefaultTimeout(5000)
  await page.route('**/*', route => route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}))
  await page.goto('http://localhost/isolated')
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  const button = name => page.getByRole('button',{name,exact:true})
  const select = async (name, label) => {
    await page.getByRole('combobox',{name}).click()
    await page.getByRole('option',{name:label}).click()
  }
  await select('贴图库账户','库A')
  await button('仅本地 1').click()
  await page.locator('.art-slot').filter({hasText:'Local'}).waitFor()
  assert.equal(await page.locator('.art-slot').count(),1)
  await button('全部 3').click()
  await button('批量编辑').click()
  await button('全选').click()
  await button('删除贴图').click()
  await button('仅移出游戏').click()
  await page.waitForFunction(() => calls.filter(c => c.path.includes('/delete-')).length===2)
  assert.deepEqual(await page.evaluate(() => calls.map(c=>c.path).filter(p=>p.includes('/delete-')).sort()),[
    '/vinyl-library/A/Dual/Dual/delete-verified','/vinyl-library/A/Game/Game/delete-verified'
  ])
  console.log('PASS mixed game and local deletion')
  await page.evaluate(() => show('04'))
  await button('+ 加入候选列表').click()
  assert.equal(await page.evaluate(() => calls.filter(c=>c.path.endsWith('/save-mark-job')).length),0)
  await select('车标字标保存位置','库B')
  await page.waitForFunction(() => calls.some(c=>c.path.endsWith('/save-mark-job') && c.body.account==='B'))
  await page.evaluate(() => show('04','two'))
  await page.getByText('合并导出 (0)',{exact:true}).waitFor()
  await page.evaluate(() => show('04','one'))
  await page.getByText('合并导出 (1)',{exact:true}).waitFor()
  console.log('PASS mark destination and per-project candidates')
  await page.evaluate(() => show('06'))
  await button('导出与采用').click()
  const sync = page.getByRole('switch',{name:'覆盖原贴图时同步到游戏'})
  await sync.waitFor()
  assert.equal(await sync.getAttribute('aria-checked'),'false')
  await sync.click()
  assert.equal(await sync.getAttribute('aria-checked'),'true')
  await button('关闭').last().click()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('formloom:editor-export')))
  await sync.waitFor()
  assert.equal(await sync.getAttribute('aria-checked'),'false')
  assert.deepEqual(errors,[])
  console.log('PASS editor button and shortcut default to local only')
} finally {
  await browser.close()
}
