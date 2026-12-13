const fs = require('node:fs/promises'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const { spawn, execFileSync } = require('node:child_process'),
  { once } = require('node:events')
const { createInterface } = require('node:readline'),
  { chromium } = require('playwright')
const root = path.resolve(__dirname, '..'),
  out = path.resolve(process.argv[2]),
  data = path.join(out, 'data'),
  fixture = process.env.FORMLOOM_FIXTURE || path.resolve(root, 'acceptance', 'fixtures', 'backing-seed')
const relocate = String.raw`
import sys,sqlite3,json,pathlib,shutil
src,dst=map(pathlib.Path,sys.argv[1:]); dst.mkdir()
for name in ['jobs.sqlite3','vinyl-library.sqlite3']:
 a=sqlite3.connect((src/name).as_uri()+'?mode=ro',uri=True);b=sqlite3.connect(dst/name);a.backup(b);a.close();b.close()
for name in ['assets','artwork','portrait-backings','editor-artifacts','jobs']:
 shutil.copytree(src/name,dst/name)
def moved(x):
 if isinstance(x,dict):return {k:moved(v) for k,v in x.items()}
 if isinstance(x,list):return [moved(v) for v in x]
 if isinstance(x,str) and x.replace(chr(92),'/').lower().startswith(src.as_posix().lower()+'/'):
  return dst.as_posix()+x.replace(chr(92),'/')[len(src.as_posix()):]
 return x
for n in ['run.json','final.json']:
 for p in (dst/'jobs').glob('*/output/'+n):
  p.write_text(json.dumps(moved(json.loads(p.read_bytes())),ensure_ascii=False),encoding='utf8')
with sqlite3.connect(dst/'jobs.sqlite3') as c:
 for job,result in c.execute('select id,result from jobs').fetchall():
  if result:c.execute('update jobs set result=? where id=?',(moved(result),job))
`
async function main() {
  await fs.mkdir(out)
  execFileSync('python', ['-X', 'utf8', '-c', relocate, fixture, data])
  const worker = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      process.env.FORMLOOM_SERVICE_SCRIPT || path.resolve(root, '..', 'service', 'Start-Formloom.ps1'),
      '-Port',
      '0',
      '-DataDirectory',
      data,
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const report = {
    scope: 'Recolored a copy of one adopted project face, no new generation',
    requests: [],
    errors: [],
  }
  let dev, browser
  try {
    const rl = createInterface({ input: worker.stdout }),
      [line] = await once(rl, 'line'),
      h = JSON.parse(line)
    rl.close()
    worker.stderr.resume()
    async function http(u, body) {
      const r = await fetch(h.address + u, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + h.token },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const value = await r.json()
      if (!r.ok) throw Error(u + ' ' + JSON.stringify(value))
      return value
    }
    const list = await http('/projects'),
      proj = await http('/projects/' + list[0].id),
      side = 'left',
      source = { kind: 'project_face', project: proj.id, side }
    const doc = await http('/editor/documents', { source })
    assert(doc.layers[0].children.length === 45)
    const { createServer } = await import('vite')
    dev = await createServer({
      root,
      server: { port: 0, host: '127.0.0.1', watch: null, hmr: false, strictPort: false },
      logLevel: 'error',
    })
    await dev.listen()
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const p = await browser.newPage()
    await p.exposeFunction('artHttp', async (cmd, args) => {
      if (cmd === 'host_ready') return { ready: true }
      if (cmd === 'http_binary') {
        const r=await fetch(h.address+args.path,{headers:{Authorization:'Bearer '+h.token}})
        return {status:r.status,contentType:r.headers.get('content-type'),dataBase64:Buffer.from(await r.arrayBuffer()).toString('base64')}
      }
      if (cmd !== 'http_json') throw Error(cmd)
      if ((args.path === '/jobs' && args.body) || (args.path.endsWith('/jobs') && args.body))
        throw Error('Generation forbidden in this acceptance')
      const value = await http(args.path, args.body ?? undefined)
      report.requests.push([args.method, args.path])
      return { status: 200, body: value }
    })
    await p.addInitScript(() => {
      window.isTauri = true
      window.__TAURI_INTERNALS__ = { invoke: (...args) => window.artHttp(...args) }
      localStorage.setItem('formloom.settings', JSON.stringify({ splash: false }))
    })
    p.on('pageerror', (e) => report.errors.push(e.message))
    await p.goto(dev.resolvedUrls.local[0])
    await p.getByRole('button',{name:'打开工程',exact:true}).click()
    await p.getByRole('dialog').getByRole('button',{name:new RegExp(proj.name)}).click()
    const palette=p.getByRole('button',{name:'从当前立绘提取五色',exact:true})
    await palette.click()
    await palette.waitFor({state:'hidden'})
    const painted=await http('/projects/'+proj.id)
    assert.equal(Object.keys(painted.palette.colors).length,5)
    const updated = await p.evaluate(
      async ({ project, side }) => {
        const { applyBackingColor, rememberBackingColor } = await import('/src/backingColor.ts')
        rememberBackingColor(project.id, side, '#3586A1')
        const changed = await applyBackingColor(project, side)
        const same = await applyBackingColor(changed, side)
        if (changed.revision !== same.revision) throw Error('Repeated material application changed project')
        return same
      },
      { project: painted, side }
    )
    const changed = await http('/editor/documents', { source })
    assert.deepEqual(changed.layers.slice(1), doc.layers.slice(1))
    assert.equal(changed.layers[0].children.length, 45)
    assert.deepEqual(
      changed.layers[0].children.map((v) => v.color),
      Array(45).fill([53, 134, 161])
    )
    for (let i = 0; i < 45; i++) {
      const { color: _, ...a } = changed.layers[0].children[i],
        { color: __, ...b } = doc.layers[0].children[i]
      assert.deepEqual(a, b)
    }
    const pre = await http('/projects/' + proj.id + '/export-preflight?revision=' + updated.revision)
    const exp = await http('/projects/' + proj.id + '/export', { revision: updated.revision, faces: [side] })
    const base = exp.directory || exp.folder || exp.path
    assert(base)
    const rootFolder = path.resolve(base)
    assert(rootFolder.startsWith(data))
    const exportJson = JSON.parse(await fs.readFile(path.join(rootFolder, 'project-placement.json'), 'utf8'))
    const files = Object.values(exportJson.groups)
    assert(files.length > 0)
    const binary = await fs.readFile(path.join(rootFolder, files[0].folder, 'C_group'))
    const reopened = await http('/editor/documents', {
      source: { kind: 'c_group', data_base64: binary.toString('base64') },
    })
    assert.deepEqual(changed.layers, reopened.layers)
    const counts = (n) => n.reduce((s, t) => s + (t.type === 'group' ? counts(t.children) : 1), 0)
    report.checks = {
      project: proj.id,
      oldRev: proj.revision,
      newRev: updated.revision,
      backingLeaves: 45,
      color: '#3586A1',
      palette:Object.keys(painted.palette.colors),
      sourceAlphaAndGeometryUnchanged: true,
      remainingIdenticalLeaves: counts(changed.layers.slice(1)),
      exportedLayers: counts(reopened.layers),
      package: exp,
      preflight: pre.faces[side],
      independentGroupSha: require('node:crypto').createHash('sha256').update(binary).digest('hex'),
    }
    assert.equal(report.errors.length, 0)
    report.ok = true
  } catch (e) {
    report.error = e.stack
    throw e
  } finally {
    if (browser) await browser.close()
    if (dev) await dev.close()
    if (worker.exitCode === null) {
      const child = spawn('taskkill.exe', ['/pid', String(worker.pid), '/t', '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      await once(child, 'exit')
    }
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
