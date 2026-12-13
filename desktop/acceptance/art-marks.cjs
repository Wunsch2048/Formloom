const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { createInterface } = require('node:readline')
const fs = require('node:fs/promises'),
  path = require('node:path'),
  crypto = require('node:crypto')
const { chromium } = require('playwright')
const root = path.resolve(__dirname, '..')
const { strict: assert } = require('node:assert')
const graph = process.env.FORMLOOM_SERVICE_SCRIPT || path.resolve(root, '..', 'service', 'Start-Formloom.ps1')
const art = process.env.FORMLOOM_TEST_ART || path.resolve(root, 'acceptance', 'fixtures', 'art.png')
const intel = process.env.FORMLOOM_TEST_MARK || path.resolve(root, 'acceptance', 'fixtures', 'mark.png')
const poster = process.env.FORMLOOM_TEST_POSTER || path.resolve(root, 'acceptance', 'fixtures', 'poster.jpg')
const out = path.resolve(process.argv[2] || 'art-mark-smoke-' + Date.now())
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const report = {
  transport: 'Headless Edge via isolated test IPC bridge to actual unified service',
  errors: [],
  checks: {},
  requests: [],
}
async function main() {
  await fs.mkdir(out)
  const data = path.join(out, 'data'),
    prior = process.argv[3]
  if (prior) await fs.cp(path.join(prior, 'data'), data, { recursive: true })
  const worker = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', graph, '-Port', '0', '-DataDirectory', data],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let host, service, tab, dev
  worker.stderr.on('data', () => {})
  try {
    const rl = createInterface({ input: worker.stdout }),
      [handshake] = await once(rl, 'line')
    host = JSON.parse(handshake)
    rl.close()
    async function post(url, body) {
      const res = await fetch(host.address + url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + host.token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const v = await res.json()
      if (!res.ok) throw Error(url + ' ' + JSON.stringify(v))
      return v
    }
    if (process.env.FORMLOOM_GAME_MEDIA) {
      await post('/vehicles/index', { media_dir: process.env.FORMLOOM_GAME_MEDIA })
    }
    const project = prior
      ? (await post('/projects'))[0]
      : await post('/projects', { name: 'ArtMarks ' + Date.now(), ordinal: 1273 })
    const { createServer } = await import('vite')
    dev = await createServer({
      root,
      server: { port: 0, watch: null, hmr: false, strictPort: false, host: '127.0.0.1' },
      logLevel: 'error',
    })
    await dev.listen()
    service = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    })
    tab = await service.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    tab.setDefaultTimeout(24000)
    const picks = [],
      allowed = new Set(),
      received = []
    await tab.exposeBinding('__localHost', async (_, { cmd, args }) => {
      if (cmd === 'host_ready') return { ready: true }
      if (cmd === 'choose_path') {
        const p = picks.shift()
        if (!p) throw Error('Missing picker fixture')
        allowed.add(p)
        return p
      }
      if (cmd === 'read_picked_file') {
        assert(allowed.has(args.path))
        return (await fs.readFile(args.path)).toString('base64')
      }
      if (cmd === 'import_png') {
        const p = path.join(out, 'staged-' + crypto.randomUUID() + '.png')
        await fs.writeFile(p, Buffer.from(args.dataBase64, 'base64'))
        return post('/assets', { path: p })
      }
      if (cmd === 'save_file') {
        const p = path.join(out, args.name)
        await fs.writeFile(p, Buffer.from(args.dataBase64, 'base64'))
        return p
      }
      if (cmd === 'http_json' || cmd === 'http_binary') {
        const res = await fetch(host.address + args.path, {
          method: args.method,
          headers: { Authorization: 'Bearer ' + host.token, 'content-type': 'application/json' },
          body: args.method === 'POST' ? JSON.stringify(args.body || {}) : undefined,
        })
        if (!['/jobs', '/capabilities'].includes(args.path))
          report.requests.push([args.method, args.path, res.status])
        if (cmd === 'http_json') {
          const body = await res.json()
          if (args.method === 'POST' && args.path === '/module-c/jobs') received.push(body)
          return { status: res.status, body }
        }
        return {
          status: res.status,
          contentType: res.headers.get('content-type'),
          dataBase64: Buffer.from(await res.arrayBuffer()).toString('base64'),
        }
      }
      if (cmd.startsWith('plugin:event|')) return 1
      throw Error('Unexpected IPC ' + cmd)
    })
    await tab.addInitScript(() => {
      window.isTauri = true
      window.__TAURI_INTERNALS__ = {
        invoke: (cmd, args) => window.__localHost({ cmd, args }),
        transformCallback: () => 1,
        unregisterCallback: () => {},
      }
      localStorage.setItem('formloom.settings', JSON.stringify({ splash: false }))
    })
    tab.on('pageerror', (err) => report.errors.push(err.message))
    tab.on('console', (msg) => {
      if (msg.type() === 'error') report.errors.push(msg.text())
    })
    await tab.goto(dev.resolvedUrls.local[0])
    await tab.getByRole('button', { name: '打开工程', exact: true }).click()
    await tab.getByRole('button', { name: new RegExp(project.name) }).click()
    const a = tab.locator('#page-m02'),
      m = tab.locator('#page-m04')
    async function goto(label) {
      await tab
        .getByRole('navigation')
        .getByRole('button', { name: new RegExp(label) })
        .click()
    }
    async function latest() {
      return post('/projects/' + project.id)
    }
    async function waitFor(fn) {
      for (let i = 0; i < 300; i++) {
        let value = await fn()
        if (value) return value
        await sleep(500)
      }
      throw Error('Wait timed out')
    }
    if (prior) {
      const imported = (await latest()).faces.left.artwork_revision
      await a.locator('.fl-art-image img').waitFor()
      await a.getByRole('button', { name: '去背景', exact: true }).click()
      await waitFor(async () => (await latest()).faces.left.artwork_revision !== imported)
      await a.getByRole('button', { name: '主体提纯', exact: true }).click()
      const image = a.locator('.fl-art-image svg'),
        box = await image.boundingBox()
      await image.click({ position: { x: Math.round(box.width * 0.49), y: Math.round(box.height * 0.55) } })
      await a.getByRole('button', { name: '应用预处理' }).click()
      await waitFor(() => report.requests.some((r) => r[1].endsWith('/refine') && r[2] === 200))
      await a.getByRole('button', { name: '纯线稿', exact: true }).click()
      await waitFor(() => report.requests.some((r) => r[1].endsWith('/lineart') && r[2] === 200))
      await goto('车壳生图')
      await tab.locator('#page-m03').getByRole('button', { name: '底影与融车', exact: true }).click()
      await tab.locator('#page-m03').getByRole('button', { name: '纯线稿', exact: true }).waitFor()
      assert.equal(
        await tab
          .locator('#page-m03')
          .getByRole('button', { name: '纯线稿', exact: true })
          .getAttribute('aria-pressed'),
        'true'
      )
      await goto('立绘色卡')
      await a.getByRole('button', { name: '全彩', exact: true }).click()
      await a.getByRole('button', { name: '柔雾融车', exact: true }).click()
      await waitFor(() => report.requests.some((r) => r[1].endsWith('/edge-treatment') && r[2] === 200))
      await waitFor(async () => {
        let p = await latest()
        const r = await post('/artwork/' + p.faces.left.artwork_revision)
        return r.operation?.kind === 'edge_treatment'
      })
      const processed = await latest()
      report.checks.edits = {
        matte: true,
        sam: true,
        lineart: true,
        shared03: true,
        edge: true,
        effective: processed.faces.left.artwork_revision,
      }
      await tab.setViewportSize({ width: 1024, height: 768 })
      await sleep(400)
      report.checks.compact02 = await a.evaluate((n) => ({
        height: document.documentElement.scrollHeight,
        width: document.documentElement.scrollWidth,
        slots: [...n.querySelectorAll('.art-slot')].map((k) => Math.round(k.getBoundingClientRect().top)),
        broken: [...n.querySelectorAll('img')].some((i) => i.complete && !i.naturalWidth),
      }))
      assert.equal(report.checks.compact02.height, 768)
      assert.equal(new Set(report.checks.compact02.slots).size, 1)
      await tab.screenshot({ path: path.join(out, '02-1024.png') })
      await goto('车标字标')
      const svg = path.join(out, 'rotated.svg')
      await fs.writeFile(
        svg,
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 90" width="180" height="90"><rect x="60" y="30" width="60" height="20" fill="#eb381e" transform="rotate(20 90 45)"/></svg>'
      )
      picks.push(svg)
      await m.getByRole('button', { name: '导入图片 (PNG/SVG)', exact: true }).click()
      await m.getByRole('img', { name: '输入原图' }).waitFor()
      const selected = await m
        .getByRole('img', { name: '输入原图' })
        .evaluate((i) => [i.naturalWidth, i.naturalHeight])
      assert.deepEqual(selected, [720, 360])
      report.checks.svg = { size: selected }
      const receivedLast = JSON.parse(await fs.readFile(path.join(prior, 'report.json'), 'utf8')).checks
      const seed = await post('/module-c/jobs/' + receivedLast.intel.id)
      await tab.evaluate(
        ({ seed, project }) => {
          localStorage.setItem(
            'formloom.jobs',
            JSON.stringify([
              {
                kind: 'mark',
                id: seed.id,
                row: { ...seed, uiLabel: 'intel', uiProject: project.id, uiRevision: null },
              },
            ])
          )
          const selected = localStorage.getItem('formloom.settings')
          localStorage.setItem('formloom.settings', selected || '{}')
        },
        { seed, project }
      )
      const docs = await post('/editor/documents', { source: { kind: 'module_c', job: seed.id } })
      const huge = docs.layers.map((a, z) => ({ ...a, z })),
        items = []
      const leaves = (values) => values.flatMap((n) => (n.type === 'group' ? leaves(n.children) : [n]))
      for (const count of [1500, 1500, 1501]) {
        const doc = await post('/editor/documents', { source: { kind: 'blank' } })
        const n = Math.floor(count / seed.result.layers)
        const groups = Array.from({ length: n }, (_, k) => ({
          type: 'group',
          x: ((k % 6) - 3) * 75,
          y: (Math.floor(k / 6) - 2) * 40,
          sx: 0.15,
          sy: 0.15,
          rot: 0,
          z: k,
          children: huge,
        }))
        const tail = leaves(huge)
          .slice(0, count % seed.result.layers)
          .map((v, z) => ({ ...v, z }))
        if (tail.length)
          groups.push({ type: 'group', x: 0, y: 0, sx: 0.15, sy: 0.15, rot: 0, z: n, children: tail })
        const saved = await post('/editor/documents/' + doc.id + '/layers', {
          revision: doc.revision,
          layers: groups,
        })
        assert.equal(leaves(saved.layers).length, count)
        items.push({
          kind: 'mark',
          id: 'checked' + items.length,
          project: project.id,
          layers: count,
          label: '实层控制 ' + (items.length + 1),
          meta: { document: saved.id, revision: saved.revision },
        })
      }
      await tab.evaluate((items) => localStorage.setItem('formloom.items', JSON.stringify(items)), items)
      await tab.reload()
      await tab.getByRole('button', { name: '打开工程', exact: true }).click()
      await tab
        .getByRole('dialog')
        .getByRole('button', { name: new RegExp(project.name) })
        .click()
      await goto('车标字标')
      for (const row of items.slice(0, 2))
        await m.getByRole('checkbox', { name: '选择 ' + row.label }).check()
      const merged = m.getByRole('button', { name: '合并选中图组', exact: true })
      assert(await merged.isEnabled())
      await merged.click()
      await m.getByRole('button', { name: '下载合包 · 3000 层', exact: true }).click({ timeout: 150000 })
      await waitFor(() =>
        fs.access(path.join(out, 'FLmarks.zip')).then(
          () => true,
          () => false
        )
      )
      const { unzipSync } = require('fflate'),
        zip = unzipSync(await fs.readFile(path.join(out, 'FLmarks.zip')))
      const replay = await post('/editor/documents', {
        source: { kind: 'c_group', data_base64: Buffer.from(zip['group/C_group']).toString('base64') },
      })
      assert.equal(leaves(replay.layers).length, 3000)
      assert(zip['readback.png']?.byteLength > 67)
      await m.getByRole('checkbox', { name: '选择 ' + items[1].label }).uncheck()
      await m.getByRole('checkbox', { name: '选择 ' + items[2].label }).check()
      const docsCount = () =>
        Number(
          execFileSync(
            'python',
            [
              '-c',
              'import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute("select count(*) from editor_documents").fetchone()[0])',
              path.join(data, 'jobs.sqlite3'),
            ],
            { encoding: 'utf8' }
          ).trim()
        )
      const beforeDocs = docsCount(),
        calls = report.requests.filter((v) => v[1].startsWith('/editor/')).length
      assert(await merged.isDisabled())
      await merged.evaluate((b) => b.click())
      await sleep(1000)
      const afterDocs = docsCount(),
        afterCalls = report.requests.filter((v) => v[1].startsWith('/editor/')).length
      assert.equal(calls, afterCalls)
      assert.equal(beforeDocs, afterDocs)
      report.checks.guard = {
        sourceLayers: seed.result.layers,
        controlCounts: items.map((i) => i.layers),
        allowed: 3000,
        decoded: leaves(replay.layers).length,
        pngBytes: zip['readback.png'].byteLength,
        blocked: 3001,
        requests: afterCalls - calls,
        documents: afterDocs - beforeDocs,
      }
      await tab.screenshot({ path: path.join(out, '04-budget-guard.png') })
      assert.equal(report.errors.length, 0)
      report.ok = true
      return
    }
    picks.push(art)
    await a.getByRole('button', { name: '导入立绘', exact: true }).click()
    const imported = await waitFor(async () => {
      let p = await latest()
      return p.palette && p.faces.left.artwork_revision && p
    })
    report.checks.artwork = {
      id: imported.faces.left.artwork_revision,
      roles: Object.keys(imported.palette.colors),
    }
    await a.locator('.fl-art-image img').waitFor()
    assert.equal(await a.locator('.slot-grid .art-slot').count(), 5)
    await a.getByRole('button', { name: '主体提纯', exact: true }).click()
    await a.getByRole('button', { name: '清除浮件' }).click()
    await a.getByRole('button', { name: /组件/ }).waitFor()
    await a.getByRole('button', { name: /^投影$/ }).click()
    await a.getByRole('button', { name: '自定义颜色', exact: true }).click()
    const pop = tab.getByRole('dialog', { name: '自定义色卡' })
    await pop.getByRole('textbox', { name: 'Hex 颜色' }).fill('#3586A1')
    await pop.getByRole('button', { name: '应用', exact: true }).click()
    const backed = await waitFor(async () => {
      const p = await latest()
      return (
        p.faces.left.backing?.layers &&
        (await tab.evaluate(
          (id) => localStorage.getItem('formloom.backingColor.' + id + '.left') === '#3586A1',
          project.id
        )) &&
        p
      )
    })
    report.checks.backing = { leaves: backed.faces.left.backing.layers, color: '#3586A1' }
    await a.screenshot({ path: path.join(out, '02-1440.png') })
    await goto('车标字标')
    picks.push(intel)
    await m.getByRole('button', { name: '导入图片 (PNG/SVG)', exact: true }).click()
    await m.locator('img[alt="输入原图"]').waitFor()
    await m.getByRole('button', { name: 'CPU', exact: true }).click()
    await m.getByRole('button', { name: '开始生成', exact: true }).click()
    let first = await waitFor(
      async () =>
        received[0]?.id &&
        (await post('/module-c/jobs/' + received[0].id).then((r) => {
          if (r.status === 'failed') throw Error(JSON.stringify(r.error))
          return r.status === 'complete' && r
        }))
    )
    await m.getByRole('img', { name: /320px 回读/ }).waitFor()
    await m.getByRole('button', { name: '分屏对比' }).click()
    await m.getByRole('button', { name: '96px', exact: true }).click()
    await m.getByRole('img', { name: /96px 回读/ }).waitFor()
    await m.screenshot({ path: path.join(out, '04-1440.png') })
    report.checks.intel = { id: first.id, layers: first.result.layers, selected: first.routing.selected }
    await m.getByRole('button', { name: '键盘打字' }).click()
    picks.push('C:/Windows/Fonts/arial.ttf')
    await m.getByRole('button', { name: /导入字体/ }).click()
    await m.getByText('arial.ttf', { exact: true }).waitFor()
    await m.getByRole('textbox', { name: '字标文字' }).fill('E')
    await m.getByRole('button', { name: '开始生成', exact: true }).click()
    const letter = await waitFor(
      async () =>
        received[1]?.id &&
        (await post('/module-c/jobs/' + received[1].id).then((r) => {
          if (r.status === 'failed') throw Error(JSON.stringify(r))
          return r.status === 'complete' && r
        }))
    )
    report.checks.font = { id: letter.id, layers: letter.result.layers, selected: letter.routing.selected }
    await waitFor(() =>
      m
        .locator('.fl-pack-row')
        .count()
        .then((n) => n === 2)
    )
    for (const box of await m.locator('.fl-pack-row input').all()) await box.check()
    await m.getByRole('button', { name: '合并选中图组' }).click()
    await m.getByRole('button', { name: /下载合包/ }).click()
    await waitFor(() =>
      fs.access(path.join(out, 'FLmarks.zip')).then(
        () => true,
        () => false
      )
    )
    const sum = first.result.layers + letter.result.layers
    report.checks.merged = { leaves: sum, zipBytes: (await fs.stat(path.join(out, 'FLmarks.zip'))).size }
    picks.push(poster)
    await m.getByRole('button', { name: '海报拆字' }).click()
    await m.getByRole('group', { name: '海报字块' }).waitFor()
    report.checks.poster = { blocks: await m.locator('.fl-tiles button').count() }
    await m.getByRole('button', { name: '字块 1', exact: true }).click()
    assert(await m.getByRole('button', { name: '开始生成', exact: true }).isEnabled())
    await m.getByRole('button', { name: '返回', exact: true }).click()
    const slider = m.getByRole('slider', { name: '图标层数上限' })
    await slider.focus()
    await slider.press('End')
      const advertised=(await post('/capabilities')).module_c.budget
      const ceiling=Array.isArray(advertised)?advertised[1]:advertised.max
      assert.equal(await slider.getAttribute('max'),String(ceiling))
      assert.equal(await slider.inputValue(),String(ceiling))
    for (const width of [1440, 1024, 800]) {
      await tab.setViewportSize({ width, height: 900 })
      for (const [label, sel] of [
        ['立绘色卡', '#page-m02'],
        ['车标字标', '#page-m04'],
      ]) {
        await goto(label)
        await sleep(300)
        const stat = await tab
          .locator(sel)
          .evaluate((n) => ({
            overflow: document.documentElement.scrollWidth - innerWidth,
            broken: [...n.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0).length,
          }))
        report.checks[label + '-' + width] = stat
        assert(stat.overflow <= 1 && stat.broken === 0)
      }
    }
    assert.equal(report.errors.length, 0)
    report.ok = true
  } catch (e) {
    report.error = e.stack || String(e)
    if (tab) await tab.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {})
    throw e
  } finally {
    if (service) await service.close()
    if (dev) await dev.close()
    if (worker.exitCode === null) {
      const stop = spawn('taskkill.exe', ['/pid', String(worker.pid), '/t', '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      await once(stop, 'exit')
    }
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
