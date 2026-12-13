// 05, production React with synthetic projects, accounts and service responses.
// Browser traffic is intercepted. No real save directory, user settings or host calls.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const cwd = fileURLToPath(new URL('../src/', import.meta.url))
const bundle = await build({
  bundle: true, write: false, absWorkingDir: cwd, jsx: 'automatic', loader: { '.css': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'isolated-delivery',
    setup(builder) {
      builder.onResolve({filter:/^\.\.?\/(api|store)$/}, ({path}) => ({
        path:path.split('/').pop(), namespace:'fixture',
      }))
      builder.onLoad({filter:/.*/, namespace:'fixture'}, ({path}) => ({
        resolveDir:cwd, contents:path==='store' ? `
          export const useApp = () => window.ctx, persist = () => {}, recall = (_, value) => value
        ` : `
          export * from './api.ts'
          export const api = (...args) => window.request(...args)
          export const bytes = (...args) => window.download(...args)
        `,
      }))
    },
  }],
  stdin:{resolveDir:cwd,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client'
    import {zipSync} from 'fflate'
    import {Delivery} from './Export'
    const root = createRoot(document.getElementById('root'))
    const accounts = ['A','B'].map(account => ({account, label:'玩家'+account, profile:'profile'+account}))
    window.controls = {count:1,garage:'A',outcome:'written',defer:'',writes:[],notices:[]}
    const ctrl = window.controls
    sessionStorage.setItem('fl.exp.writeReceipt', JSON.stringify({summary:'无关旧回执'}))
    const gate = async stage => {
      if (ctrl.defer === stage) await new Promise(resolve => {
        window.release = () => {
          window.release = undefined
          ctrl.defer = ''
          resolve()
        }
      })
    }
    window.download = async path => {
      if (path !== '/mock.zip') throw Error('Unexpected download '+path)
      await gate('prepare')
      return zipSync({'group/C_group':new Uint8Array([1,2,3])})
    }
    window.request = async (path,body) => {
      if (path.endsWith('/write-options')) return {accounts:accounts.slice(0,ctrl.count)}
      if (path==='/vehicles/player-garage') return {selected:ctrl.garage}
      if (path.includes('/export-preflight')) return {project:path.split('/')[2],revision:1,faces:{}}
      if (path.endsWith('/paint-recipe') || path.endsWith('/exports')) return {}
      if (path.endsWith('/write-selected')) {
        ctrl.writes.push(body.account)
        await gate('result')
        if (ctrl.outcome === 'throw') throw Error('隔离写入失败')
        if (ctrl.outcome === 'empty') return {groups:[]}
        return {groups:[{name:'Test'+body.account,slot:'fixture',layers:3,status:ctrl.outcome,
          archived:ctrl.outcome!=='failed',error:ctrl.outcome==='failed'?'该组失败':undefined}]}
      }
      throw Error('Unexpected route '+path)
    }
    window.show = (project='one',page='05') => {
      window.ctx = {page,project:{id:project,revision:1,faces:{}},settings:{safeLimit:3000},removedItems:new Set(),
        notify:message=>ctrl.notices.push(message),items:[{kind:'mark',id:'sample',label:'Logo-'+project,
        layers:3,download:'/mock.zip',project}]}
      root.render(<Delivery/>)
    }
    window.show()
  `},
})
const browser = await chromium.launch({channel:'msedge',headless:true})
try {
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  const errors = []
  page.on('pageerror', error => { errors.push(String(error)); console.error(error) })
  page.setDefaultTimeout(4000)
  await page.route('**/*', route => route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}))
  await page.goto('http://localhost/isolated')
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  const write = page.getByRole('button',{name:'直接写入游戏',exact:true})
  const receipt = page.locator('.fl-persistent-receipt')
  const detail = page.getByText('上次写入',{exact:true})
  const changed = page.getByRole('checkbox',{name:/与 01 车库账号不同/})
  const select = async name => {
    await page.getByRole('combobox',{name:'游戏账号',exact:true}).click()
    await page.getByRole('option',{name,exact:true}).click()
  }
  const configure = opts => page.evaluate(opts => Object.assign(window.controls,opts),opts)
  const writes = () => page.evaluate(() => window.controls.writes)
  const noReceipt = async () => {
    assert.equal(await receipt.count(),0)
    assert.equal(await detail.count(),0)
  }
  const project = async id => {
    await page.evaluate(id=>show(id),id)
    await page.getByText('Logo-'+id,{exact:true}).waitFor()
  }
  await page.getByText('玩家A',{exact:true}).waitFor()
  await noReceipt()
  await write.click()
  await receipt.waitFor()
  assert.match(await receipt.innerText(),/玩家A.*已写入游戏 1 组/)
  assert.deepEqual(await writes(),['A'])
  await configure({outcome:'throw'})
  await write.click()
  await page.getByText('隔离写入失败',{exact:true}).waitFor()
  await noReceipt()
  await configure({outcome:'failed'})
  await write.click()
  await page.locator('.fl-persistent-receipt.is-warn').waitFor()
  assert.match(await receipt.innerText(),/1 组未写入/)
  await configure({outcome:'empty'})
  await write.click()
  await page.getByText(/写入未返回任何图组/).waitFor()
  await noReceipt()
  console.log('PASS single target, ignored legacy receipt, failed and empty responses')
  await configure({count:2,outcome:'written'})
  await page.evaluate(()=>show('one','04'))
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  await project('one')
  await page.getByRole('combobox',{name:'游戏账号',exact:true}).waitFor()
  assert.equal(await write.isDisabled(),true)
  await select('玩家A')
  await write.click()
  await receipt.waitFor()
  await select('玩家B')
  await changed.waitFor()
  await noReceipt()
  assert.equal(await write.isDisabled(),true)
  await changed.check()
  await write.click()
  await receipt.waitFor()
  assert.match(await receipt.innerText(),/玩家B.*已写入游戏 1 组/)
  assert.deepEqual(await writes(),['A','A','A','A','A','B'])
  await project('two')
  await noReceipt()
  assert.equal(await changed.isChecked(),false)
  assert.equal(await write.isDisabled(),true)
  console.log('PASS multi-account selection, mismatch approval, reset on project change')
  await select('玩家A')
  await configure({defer:'prepare'})
  await write.click()
  await page.waitForFunction(()=>!!window.release)
  await project('three')
  await page.evaluate(()=>window.release())
  await write.waitFor()
  assert.equal((await writes()).length,6)
  await noReceipt()
  await configure({defer:'result',outcome:'existing'})
  await write.click()
  await page.waitForFunction(()=>!!window.release)
  await project('four')
  await page.evaluate(()=>window.release())
  await write.waitFor()
  await noReceipt()
  assert.equal((await writes()).length,7)
  assert.equal(await page.getByRole('alertdialog').count(),0)
  await write.click()
  await page.getByRole('alertdialog').waitFor()
  assert.match(await receipt.innerText(),/已存在/)
  assert.deepEqual(errors,[])
  console.log('PASS project switch before dispatch and after dispatch, scoped duplicate alert')
} finally {
  await browser.close()
}
