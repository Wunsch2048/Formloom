const path = require('node:path'),
  fs = require('node:fs/promises'),
  assert = require('node:assert/strict')
const { spawn } = require('node:child_process'),
  { once } = require('node:events'),
  { createInterface } = require('node:readline')
const { chromium } = require('playwright')
const root = path.resolve(__dirname, '..'),
  out = path.resolve(process.argv[2]),
  seed = process.env.FORMLOOM_SEED || path.resolve(root, 'acceptance', 'fixtures', 'art-marks-seed')
async function main() {
  await fs.mkdir(out)
  const data = path.join(out, 'data')
  await fs.cp(path.join(seed, 'data'), data, { recursive: true })
  const service = spawn(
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
  service.stderr.resume()
  let browser,
    dev,
    tab,
    budgetOverride = null,
    observed = []
  const evidence = { errors: [], sizes: {}, noGenerationSubmitted: true }
  try {
    const rl = createInterface({ input: service.stdout }),
      [line] = await once(rl, 'line'),
      h = JSON.parse(line)
    rl.close()
    async function api(u) {
      const r = await fetch(h.address + u, { headers: { Authorization: 'Bearer ' + h.token } })
      assert(r.ok, u)
      return r.json()
    }
    const project = (await api('/projects'))[0],
      previous = JSON.parse(await fs.readFile(path.join(seed, 'report.json'), 'utf8')).checks
    const saved = await api('/module-c/jobs/' + previous.font.id),
      source = (await api('/assets/' + saved.asset_id + '/revisions'))[0]
    const init = { ...saved, uiProject: project.id, uiRevision: source.id, uiLabel: 'E' }
    const { createServer } = await import('vite')
    dev = await createServer({
      root,
      server: { port: 0, host: '127.0.0.1', watch: null, hmr: false },
      logLevel: 'error',
      plugins: [
        {
          name: 'test-capability-refresh',
          enforce: 'pre',
          transform(s, id) {
            if (!id.endsWith('/src/main.tsx')) return
            return s
              .replace('AppProvider, recall', 'AppProvider, useApp, recall')
              .replace(
                'createRoot(document',
                'function Refresh(){window.__testBoot=useApp().boot;return null}\ncreateRoot(document'
              )
              .replace('<App />', '<Refresh/><App />')
          },
        },
      ],
    })
    await dev.listen()
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    tab = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    await tab.exposeBinding('__formloom', async (_, { cmd, args }) => {
      if (cmd === 'host_ready') return { ready: true }
      if (cmd === 'import_png') {
        const file = path.join(out, 'input-' + Date.now() + '.png')
        await fs.writeFile(file, Buffer.from(args.dataBase64, 'base64'))
        const r = await fetch(h.address + '/assets', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: file }),
        })
        return r.json()
      }
      if (cmd !== 'http_json' && cmd !== 'http_binary') throw Error(cmd)
      if (args.path === '/module-c/jobs' && args.method === 'POST') {
        observed.push(args.body)
        return { status: 409, body: { detail: '验收仅捕获预算' } }
      }
      if (args.path.endsWith('/detect')) return { status: 200, body: { boxes: [], source_size: [0, 0] } }
      const r = await fetch(h.address + args.path, {
        method: args.method,
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: args.method === 'POST' ? JSON.stringify(args.body || {}) : undefined,
      })
      if (cmd === 'http_binary')
        return {
          status: r.status,
          contentType: r.headers.get('content-type'),
          dataBase64: Buffer.from(await r.arrayBuffer()).toString('base64'),
        }
      const body = await r.json()
      if (args.path === '/capabilities' && budgetOverride) body.module_c.budget = budgetOverride
      return { status: r.status, body }
    })
    await tab.addInitScript((init) => {
      window.isTauri = true
      window.__TAURI_INTERNALS__ = { invoke: (cmd, args) => window.__formloom({ cmd, args }) }
      localStorage.setItem('formloom.settings', JSON.stringify({ splash: false, theme: 'light' }))
      localStorage.setItem('formloom.jobs', JSON.stringify([{ kind: 'mark', id: init.id, row: init }]))
    }, init)
    tab.on('console', (e) => {
      if (e.type() === 'error') evidence.errors.push({ message: e.text(), url: e.location().url })
    })
    tab.on('pageerror', (e) => evidence.errors.push(e.message))
    tab.on('requestfailed', (req) => {
      ;(evidence.failedRequests ??= []).push({ url: req.url(), reason: req.failure()?.errorText })
    })
    await tab.addInitScript(() => {
      window.__blobOrigins = new Map()
      const original = URL.createObjectURL
      URL.createObjectURL = function (blob) {
        const url = original.call(URL, blob)
        window.__blobOrigins.set(url, new Error().stack)
        return url
      }
    })
    await tab.goto(dev.resolvedUrls.local[0])
    await tab.getByRole('button', { name: '打开工程', exact: true }).click()
    await tab
      .getByRole('dialog')
      .getByRole('button', { name: new RegExp(project.name) })
      .click()
    const art = tab.locator('#page-m02'),
      marks = tab.locator('#page-m04'),
      nav = tab.getByRole('navigation')
    await art.locator('.fl-art-image img').waitFor()
    for (const [width, height] of [
      [1440, 900],
      [1024, 768],
      [820, 700],
    ]) {
      await tab.setViewportSize({ width, height })
      await nav.getByRole('button', { name: /立绘色卡/ }).click()
      await tab.waitForTimeout(350)
      const a = await art.evaluate((n) => {
        const rect = (s) => n.querySelector(s).getBoundingClientRect()
        const mid = (e) => {
          const r = e.getBoundingClientRect()
          return Math.round(r.y + r.height / 2)
        }
        const cards = [...n.querySelectorAll('.m02-bottom-grid>.ctrl-card')].map((el) =>
          Math.round(el.getBoundingClientRect().height)
        )
        const empty = [...n.querySelectorAll('.empty-art')],
          rows = Object.values([...n.querySelector('.fl-effect-sub').children].map(mid))
        return {
          cards,
          rows,
          empty: empty.length,
          emptyBorder: getComputedStyle(empty[0]).borderStyle,
          slotRows: new Set([...n.querySelectorAll('.art-slot')].map(mid)).size,
          overflow: document.documentElement.scrollWidth - innerWidth,
          height: document.documentElement.scrollHeight,
        }
      })
      assert.equal(a.emptyBorder, 'dashed')
      assert.equal(a.empty, 4)
      assert.equal(a.slotRows, 1)
      assert(Math.max(...a.cards) < 300)
      assert(Math.max(...a.rows) - Math.min(...a.rows) <= 2)
      assert.equal(a.overflow, 0)
      assert.equal(a.height, height)
      assert.equal(await art.getByRole('button', { name: '动漫主体', exact: true }).count(), 1)
      await art.getByRole('button', { name: '通用精细', exact: true }).click()
      assert.equal(
        await art.getByRole('button', { name: '通用精细', exact: true }).getAttribute('aria-pressed'),
        'true'
      )
      await art.screenshot({ path: path.join(out, '02-' + width + '.png') })
      await nav.getByRole('button', { name: /车标字标/ }).click()
      await marks.getByRole('button', { name: '键盘打字' }).click()
      const text = marks.getByRole('textbox', { name: '字标文字' })
      await text.fill('E')
      await marks.locator('.fl-pack-row button').filter({ hasText: /^E$/ }).click()
      await marks.getByRole('img', { name: /实包 .*px 回读/ }).waitFor()
      await tab.waitForTimeout(300)
      const m = await marks.evaluate((n) => {
        const rect = (s) => n.querySelector(s).getBoundingClientRect(),
          mid = (e) => {
            const r = e.getBoundingClientRect()
            return Math.round(r.y + r.height / 2)
          }
        return {
          statusRows: [...n.querySelector('.fl-readback-controls').children].map(mid),
          gap: Math.round(
            rect('.fl-pack').top -
              n.querySelectorAll('.inspector .ctrl-card')[1].getBoundingClientRect().bottom
          ),
          fieldBorder: getComputedStyle(n.querySelector('.fl-type-field')).borderRadius,
          max: n.querySelector('input[type=range]').max,
          safe: n.querySelector('.fl-pack .badge').textContent,
          overflow: document.documentElement.scrollWidth - innerWidth,
        }
      })
      assert.equal(m.max, '300')
      assert(m.safe.includes('3000'))
      assert(m.gap <= 12)
      assert(Math.max(...m.statusRows) - Math.min(...m.statusRows) <= 2)
      assert.equal(m.overflow, 0)
      assert(parseFloat(m.fieldBorder) > 0)
      await marks.screenshot({ path: path.join(out, '04-' + width + '.png') })
      evidence.sizes[width] = { art: a, marks: m }
    }
    const slider = marks.getByRole('slider', { name: '图标层数上限' })
    await slider.focus()
    await slider.press('Home')
    await slider.press('End')
    assert.equal(await slider.inputValue(), '300')
    budgetOverride = { min: 12, max: 180, default: 155 }
    await tab.evaluate(() => window.__testBoot())
    await tab.waitForTimeout(200)
    assert.equal(await slider.getAttribute('max'), '180')
    assert.equal(await slider.inputValue(), '180')
    assert.equal(await slider.getAttribute('min'), '12')
    await marks.getByRole('button', { name: '开始生成', exact: true }).click()
    await tab.waitForFunction(() => !document.querySelector('#page-m04 .stage-toolbar .btn-primary').disabled)
    assert.equal(observed.at(-1).budget, 180)
    await marks.getByRole('button', { name: '恢复推荐预算', exact: true }).click()
    assert.equal(await slider.inputValue(), '155')
    await marks.getByRole('button', { name: '开始生成', exact: true }).click()
    await tab.waitForTimeout(300)
    assert(!('budget' in observed.at(-1)))
    evidence.contract = {
      installedMax: 300,
      objectCaps: budgetOverride,
      legacyClamped: observed[0].budget,
      recommendedBudgetOmitted: !('budget' in observed.at(-1)),
      safeLimit: 3000,
    }
    for (const error of evidence.errors)
      if (error.url?.startsWith('blob:'))
        error.source = await tab.evaluate((url) => window.__blobOrigins.get(url), error.url)
    assert.equal(evidence.errors.length, 0)
    evidence.ok = true
  } catch (e) {
    evidence.error = e.stack
    throw e
  } finally {
    if (tab && !evidence.ok) await tab.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {})
    if (browser) await browser.close()
    if (dev) await dev.close()
    if (service.exitCode === null) {
      const kill = spawn('taskkill.exe', ['/pid', String(service.pid), '/t', '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      await once(kill, 'exit')
    }
    await fs.writeFile(path.join(out, 'checks.json'), JSON.stringify(evidence, null, 2))
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
