// Exercises the production React pages against an isolated copy of the installed service.
// Node supplies only WebView transport and native file selection in this browser check.
import {chromium} from 'playwright'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {spawn,execFileSync} from 'node:child_process'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {unzipSync,zipSync,strFromU8} from 'fflate'
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const out=path.resolve(process.argv[2]),fixture=path.resolve(process.argv[3]),data=path.join(out,'data')
await fs.mkdir(out)
await fs.cp(fixture,data,{recursive:true,filter:p=>!p.endsWith('service.lock')&&!p.endsWith('-shm')&&!p.endsWith('-wal')})
// Existing original runs pin native files by absolute path. Relocate only pointers in the copied fixture.
const db=new DatabaseSync(path.join(data,'jobs.sqlite3'))
for(const row of db.prepare('SELECT id,result FROM jobs WHERE result IS NOT NULL').all()){
  const original=path.resolve(row.result)
  assert(original.startsWith(path.resolve(fixture)+path.sep))
  const local=path.join(data,path.relative(fixture,original));db.prepare('UPDATE jobs SET result=? WHERE id=?').run(local,row.id)
  for(const file of [local,path.join(path.dirname(local),'run.json')]){
    const raw=await fs.readFile(file,'utf8')
    const oldPrefix=path.resolve(fixture).replaceAll('\\','/'),newPrefix=path.resolve(data).replaceAll('\\','/')
    await fs.writeFile(file,raw.replaceAll(oldPrefix,newPrefix).replaceAll(oldPrefix.replaceAll('/','\\\\'),newPrefix))
  }
}
db.close()
if(process.argv[4])await fs.copyFile(path.resolve(process.argv[4]),path.join(data,'vinyl-library.sqlite3'))
const serviceScript=process.env.FORMLOOM_SERVICE_SCRIPT||path.resolve(desktop,'..','service','Start-Formloom.ps1')
const service=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',serviceScript,'-Port','0','-DataDirectory',data],{windowsHide:true,env:{...process.env,FORMLOOM_PGS_ROOT:path.join(out,'isolated-pgs')}})
const viteCli=path.join(desktop,'node_modules/vite/bin/vite.js')
const web=path.join(out,'web')
execFileSync(process.execPath,[viteCli,'build','--outDir',web],{cwd:desktop,windowsHide:true,stdio:'pipe'})
const vite=spawn(process.execPath,[viteCli,'preview','--outDir',web,'--host','127.0.0.1','--port','1442','--strictPort'],{cwd:desktop,windowsHide:true})
let browser,page
const proof={scope:'installed unified service, isolated data, production React, browser transport harness',requests:[],saves:[],errors:[],checks:{}}
let diagnostic=''
service.stderr.on('data',x=>diagnostic+=String(x).slice(-2048));vite.stdout.on('data',()=>{});vite.stderr.on('data',()=>{})
async function zipFolder(root){
  const files={}
  async function walk(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())await walk(file);else if(entry.isFile())files[path.relative(root,file).replaceAll('\\','/')]=await fs.readFile(file)}}
  await walk(root);return Buffer.from(zipSync(files,{level:0}))
}
try{
  const rl=readline.createInterface({input:service.stdout})
  const auth=await new Promise((resolve,reject)=>{rl.once('line',line=>{try{resolve(JSON.parse(line))}catch{reject(Error('Invalid handshake'))}});service.once('exit',code=>reject(Error('startup '+code+' '+diagnostic)))})
  async function req(p,body){const res=await fetch(auth.address+p,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+auth.token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return res}
  const root='/projects',projects=await (await req(root)).json(),project=(Array.isArray(projects)?projects:projects.projects??projects.items)[0]
  assert(project.id)
  const initial=await (await req('/projects/'+project.id)).json(),face=initial.faces.left
  const art=await (await req('/assets/'+face.asset_id+'/prepare',{})).json()
  assert(art.id)
  const palette=await req('/projects/'+project.id+'/palette',{revision:initial.revision,artwork_revision:art.id})
  assert.equal(palette.status,200)
  const polish=process.argv.includes('--polish')
  if(polish){
    // Keep the real archived export history and palette while exercising only CPU previews.
    const updated=await (await req('/projects/'+project.id)).json()
    const clear=await req('/projects/'+project.id+'/faces/left',{revision:updated.revision,budget:1000})
    assert.equal(clear.status,200)
  }
  const jobs=[]
  for(const e of await fs.readdir(path.join(data,'module-c'),{withFileTypes:true}))if(e.isDirectory()&&/^[0-9a-f]{32}$/.test(e.name)){
    const r=await (await req('/module-c/jobs/'+e.name)).json()
    if(r.package_status==='exported')jobs.push({kind:'mark',id:r.id,row:{...r,uiProject:project.id,uiLabel:'校验车标'}})
  }
  assert(jobs.length)
  jobs.sort((a,b)=>a.row.result.layers-b.row.result.layers)
  const j=jobs[0],j2=jobs.at(-1)
  j2.row.uiLabel='第二个实包'
  assert.notEqual(j.id,j2.id)
  const button=(text)=>page.getByRole('button',{name:text,exact:true})
  const nav=(p)=>page.locator('.topbar .spring-seg button').filter({hasText:p}).first().click()
  browser=await chromium.launch({channel:'msedge',headless:true})
  page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});page.setDefaultTimeout(20000)
  await page.exposeBinding('testInvoke',async(_c,cmd,args={})=>{
    if(cmd==='host_ready')return {ready:true}
    if(cmd==='http_json'||cmd==='http_binary'){
      const res=await req(args.path,args.method==='POST'?args.body:undefined)
      proof.requests.push({method:args.method,path:args.path,status:res.status})
      if(cmd==='http_binary')return {status:res.status,dataBase64:Buffer.from(await res.arrayBuffer()).toString('base64'),contentType:res.headers.get('Content-Type')}
      return {status:res.status,body:await res.json()}
    }
    if(cmd==='open_export_folder'){
      const folder=path.resolve(args.folder)
      assert(folder.startsWith(path.resolve(data)+path.sep))
      const id=path.basename(folder)
      assert(proof.requests.some(r=>r.path==='/projects/'+project.id+'/exports/'+id&&r.status===200))
      assert((await fs.stat(folder)).isDirectory())
      proof.checks.folder={id,verifiedDetail:true};return
    }
    if(cmd==='read_export_bundle'){
      assert(path.resolve(args.folder).startsWith(path.resolve(data)+path.sep));return (await zipFolder(args.folder)).toString('base64')
    }
    if(cmd==='save_file'){
      const p=path.join(out,String(proof.saves.length)+'-'+path.basename(args.name))
      await fs.writeFile(p,Buffer.from(args.dataBase64,'base64'));proof.saves.push(p);return p
    }
    throw Error('Unexpected browser check command '+cmd)
  })
  await page.addInitScript(({j,j2})=>{
    window.isTauri=true;window.__TAURI_INTERNALS__={invoke:(cmd,args)=>window.testInvoke(cmd,args)}
    localStorage.setItem('formloom.settings',JSON.stringify({splash:false,safeLimit:1000}))
    localStorage.setItem('formloom.jobs',JSON.stringify([j,j2]))
  },{j,j2})
  page.on('pageerror',e=>proof.errors.push(String(e)));page.on('console',e=>{if(e.type()==='error')proof.errors.push(e.text())})
  const origin='http://127.0.0.1:1442'
  for(let i=0;i<100;i++){try{if((await fetch(origin)).ok)break}catch{}await new Promise(ok=>setTimeout(ok,150))}
  await page.goto(origin);await button('打开工程').click();await page.locator('.fl-project-list button').first().click()
  await nav('导出');const selectedFace=page.locator('.exp-card.checked').first();await selectedFace.waitFor()
  if(polish){
    await page.waitForFunction(()=>document.querySelectorAll('.exp-card img').length>=2)
    const hist=page.getByRole('list',{name:'最近导出记录'}).locator('li').first()
    const time=await hist.locator('time').getAttribute('datetime'),listed=await (await req('/projects/'+project.id+'/exports')).json()
    assert.equal(time,new Date(listed.items[0].manifest_mtime*1000).toISOString())
    proof.checks.history={time,label:await hist.innerText()};assert(proof.checks.history.label.includes('层'))
    assert(await button('内存直写').isDisabled());assert(await button('整车直出').isDisabled())
    await hist.getByRole('button',{name:'打开目录'}).click();await hist.getByRole('button',{name:'下载'}).click()
    await page.waitForFunction(()=>document.body.textContent.includes('历史交付已下载'))
    assert(unzipSync(await fs.readFile(proof.saves[0]))['project-placement.json']||unzipSync(await fs.readFile(proof.saves[0]))['placement.json'])
    const sizes=await page.evaluate(()=>({thumb:document.querySelector('.exp-thumb').getBoundingClientRect().height,card:document.querySelector('.exp-card').getBoundingClientRect().width,swatch:document.querySelector('.exp-hsv-dot').getBoundingClientRect().width}))
    assert(sizes.thumb>=150&&sizes.card>=232&&sizes.swatch===16);proof.checks.sizes=sizes
    await page.screenshot({path:path.join(out,'05-1440.png')})
    await nav('离线编辑器');await button('101 矩形').click();await button('对称作图').click();await button('102 椭圆').click()
    const toolbar=page.locator('.ed-center .stage-toolbar');assert.equal(await toolbar.locator('.btn-primary').count(),1)
    const active=await toolbar.locator('[aria-pressed=true]').evaluateAll(els=>els.map(x=>getComputedStyle(x).backgroundColor))
    const primary=await toolbar.locator('.btn-primary').evaluate(x=>getComputedStyle(x).backgroundColor)
    assert.equal(active.length,2);assert(active.every(v=>v!==primary));proof.checks.toolbar={active,primary}
    await page.waitForFunction(()=>document.querySelector('.ed-svg-stage image')&&!document.querySelector('.ed-canvas-wrap .stage-corner.tr')?.textContent.includes('回读中'))
    await page.screenshot({path:path.join(out,'06-1440.png')})
    await page.setViewportSize({width:960,height:760})
    for(const mod of ['离线编辑器','导出']){await nav(mod);await page.waitForTimeout(350);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(out,(mod==='导出'?'05':'06')+'-960.png')})}
    assert(!proof.requests.some(r=>r.path==='/jobs'&&r.method==='POST'||r.path==='/module-c/jobs'&&r.method==='POST'))
    assert.deepEqual(proof.errors,[])
  }else{
  const faceSwitch=page.getByRole('switch',{name:'选择左车身',exact:true})
  await faceSwitch.waitFor();assert(await faceSwitch.isEnabled())
  const markSwitch=page.getByRole('switch',{name:'选择校验车标',exact:true})
  const other=page.getByRole('switch',{name:'选择第二个实包',exact:true}),merge=page.getByRole('switch',{name:'合并为单组导入',exact:true})
  await merge.click();assert(await button('导出所选内容').isDisabled());proof.checks.budgetLimit=await page.locator('.fl-ed-danger').first().innerText();await merge.click()
  await markSwitch.click();await other.click()
  await page.waitForFunction(()=>document.querySelectorAll('.exp-card img').length>=3)
  assert.equal(await page.locator('.exp-hsv-item').count(),5)
  await page.screenshot({path:path.join(out,'05-1440.png')})
  await button('导出所选内容').click();await page.waitForFunction(()=>document.body.textContent.includes('已导出'))
  let result=unzipSync(await fs.readFile(proof.saves[0]));assert(result['project-placement.json']);proof.checks.placement=JSON.parse(strFromU8(result['project-placement.json'])).project
  if(process.argv[4]){
    await button('还原旧档').click();const dialog=page.getByRole('dialog',{name:'离线存档副本'})
    await dialog.getByRole('button',{name:'准备副本'}).click()
    await dialog.getByText('副本状态 · 已留档').waitFor()
    await dialog.getByRole('button',{name:'在副本应用'}).click()
    await dialog.getByText('副本状态 · 已替换').waitFor()
    await dialog.getByRole('button',{name:'还原旧档'}).click()
    await dialog.getByText('副本状态 · 已还原').waitFor()
    proof.checks.rehearsal='prepared → applied → restored';await dialog.getByRole('button',{name:'关闭'}).click()
  }
  for(const sw of await page.locator('.exp-card.checked [role=switch]').all())await sw.click()
  assert(await button('导出所选内容').isDisabled())
  await markSwitch.click();await merge.click();await button('导出所选内容').click()
  for(let i=0;i<150&&proof.saves.length<2;i++)await page.waitForTimeout(100)
  assert.equal(proof.saves.length,2)
  const merged=unzipSync(await fs.readFile(proof.saves[1])),mm=JSON.parse(strFromU8(merged['manifest.json']))
  const md=await (await req('/editor/documents/'+mm.document)).json()
  assert.equal(md.layers[0].type,'group');assert(merged['readback.png'])
  const leaves=rows=>rows.reduce((sum,n)=>sum+(n.type==='group'?leaves(n.children):1),0)
  proof.checks.merge=leaves(md.layers);assert.equal(proof.checks.merge,j.row.result.layers)
  assert(await button('内存直写').isDisabled());await page.locator('#flExportName').fill('甲乙丙丁戊己庚辛壬癸𠮷');assert.equal(await page.locator('#flExportName').getAttribute('aria-invalid'),'true')
  await nav('车标字标');await button('进入编辑').click();await page.getByText('模块 C 产物',{exact:true}).waitFor()
  const editor=page.locator('.editor-grid');const firstLeaf=editor.locator('[role=treeitem]').first();await firstLeaf.click()
  await page.locator('.ed-svg-stage image').last().waitFor();await page.waitForTimeout(250)
  const before=await (await req('/module-c/jobs/'+j.id)).json()
  await page.keyboard.press('ArrowRight');await page.keyboard.press('Control+z');await page.keyboard.press('Control+Shift+z')
  await button('保存导出').click();await button('回写源').click();await page.getByText('已回写来源，独立读回已校验',{exact:true}).waitFor()
  const after=await (await req('/module-c/jobs/'+j.id)).json()
  assert.equal((before.editor_revision??0)+1,after.editor_revision);proof.checks.writeback=[before.editor_revision??0,after.editor_revision]
  const otherDoc=await (await req('/editor/documents',{source:{kind:'module_c',job:j.id}})).json(),otherLayers=otherDoc.layers
  let first=otherLayers[0];while(first.type==='group')first=first.children[0];first.x+=.1
  const otherSaved=await (await req('/editor/documents/'+otherDoc.id+'/layers',{revision:otherDoc.revision,layers:otherLayers})).json()
  assert.equal((await req('/editor/documents/'+otherDoc.id+'/writeback',{revision:otherSaved.revision,name:'FLsecond'})).status,200)
  await editor.locator('[role=treeitem]').first().click();await page.keyboard.press('ArrowLeft');await button('保存导出').click();await button('回写源').click()
  await button('打开最新来源').waitFor()
  const recovered=await page.evaluate(()=>JSON.parse(localStorage.getItem('formloom.editor.active.v1')))
  proof.checks.sourceConflict={savedDraft:recovered.doc,actualSourceRevision:(await (await req('/module-c/jobs/'+j.id)).json()).editor_revision}
  await button('打开最新来源').click()
  await page.waitForFunction(id=>JSON.parse(localStorage.getItem('formloom.editor.active.v1')).doc!==id,recovered.doc)
  await button('空白画布').click();await page.getByText('空白画布',{exact:true}).last().waitFor()
  await button('101 矩形').click();await button('102 椭圆').click();await button('103 三角').click()
  await page.keyboard.press('Delete');await page.keyboard.press('Control+z');await page.keyboard.press('Shift+ArrowRight')
  await page.waitForTimeout(1300)
  await page.screenshot({path:path.join(out,'06-1440.png')})
  await button('保存导出').click();await button('导出 ZIP').click();await page.waitForFunction(()=>!document.querySelector('.fl-ed-modal'))
  result=unzipSync(await fs.readFile(proof.saves.at(-1)));assert(result['group/C_group']&&result['readback.png']&&result['manifest.json'])
  proof.checks.blankExport=JSON.parse(strFromU8(result['manifest.json'])).files
  for(const [name,sha] of Object.entries(proof.checks.blankExport))assert.equal(createHash('sha256').update(result[name]).digest('hex'),sha)
  const draft=await page.evaluate(()=>JSON.parse(localStorage.getItem('formloom.editor.active.v1')))
  const d=await (await req('/editor/documents/'+draft.doc)).json();assert.equal(d.layers.length,3)
  // A competing edit exercises the HTTP 409 path while the user has an unsaved fourth shape.
  await (await req('/editor/documents/'+d.id+'/layers',{revision:d.revision,layers:d.layers})).json()
  await button('112 圆环').click();await page.getByText('将草稿保存到新版本',{exact:true}).waitFor();await button('将草稿保存到新版本').click()
  await page.waitForFunction(()=>document.body.textContent.includes('已将草稿保存至最新文档'))
  const updated=await (await req('/editor/documents/'+d.id)).json();assert.equal(updated.layers.length,4)
  proof.checks.conflict={before:d.revision,after:updated.revision,layers:updated.layers.length}
  await page.setViewportSize({width:960,height:760});await page.screenshot({path:path.join(out,'06-960.png')})
  for(const mod of ['离线编辑器','导出']){
    await nav(mod);await page.waitForTimeout(120)
    const layout=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,broken:[...document.querySelectorAll('img')].filter(x=>x.complete&&!x.naturalWidth).map(x=>x.alt)}))
    proof.checks['layout-'+mod]=layout;assert(layout.scroll<=layout.width);assert(!layout.broken.length)
  }
  await button('传统导入').click();await page.locator('#flExportName').fill('Formloom')
  await page.waitForFunction(()=>document.querySelectorAll('.exp-card img').length>=3)
  await page.screenshot({path:path.join(out,'05-960.png')});assert.deepEqual(proof.errors,[])
  }
  proof.ok=true
}catch(e){proof.failure=String(e?.stack??e);if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});process.exitCode=1}
finally{
  await fs.writeFile(path.join(out,'verification.json'),JSON.stringify(proof,null,2))
  await browser?.close()
  for(const child of [vite,service])if(child.pid&&child.exitCode===null){try{execFileSync('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true})}catch{}}
  console.log(JSON.stringify({ok:!!proof.ok,checks:Object.keys(proof.checks),failure:proof.failure,out}))
}

