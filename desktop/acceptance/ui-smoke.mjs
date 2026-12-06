import { chromium } from 'playwright'
import { checkMotion } from './motion.mjs'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const runFile = promisify(execFile)
async function explorerWindows() {
  const command = [
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    '$shell=New-Object -ComObject Shell.Application',
    '$items=@(foreach($window in $shell.Windows()){if($window.LocationURL -like "file:*"){[pscustomobject]@{handle=$window.HWND;folder=([uri]$window.LocationURL).LocalPath}}})',
    'ConvertTo-Json -InputObject $items -Compress',
  ].join(';')
  const {stdout} = await runFile('powershell.exe', ['-NoProfile','-Command',command], {windowsHide:true})
  return JSON.parse(stdout)
}
const [dataDir, out] = process.argv.slice(2)
if (!dataDir || !out)
  throw new Error(
    'Usage: node acceptance/ui-smoke.mjs <isolated-data> <new-report-directory>',
  )
await mkdir(out, { recursive: true })
const port = await new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const port = server.address().port
    server.close(() => resolve(port))
  })
})
const exe = process.env.FORMLOOM_CHECK_EXE || path.join(root, 'src-tauri/target/release/formloom.exe')
const host = spawn(exe, [], {
  env: {
    ...process.env,
    FORMLOOM_DATA_ROOT: path.resolve(dataDir),
    WEBVIEW2_USER_DATA_FOLDER: path.resolve(out, 'profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
  },
  stdio: 'ignore',
  windowsHide: true,
})
let browser
const report = {
  executable: exe,
  process: host.pid,
  pages: [],
  errors: [],
  actions: [],
  issues: [],
}
try {
  let endpoint
  for (let i = 0; i < 150; i++) {
    if (host.exitCode != null)
      throw new Error('Desktop exited ' + host.exitCode)
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/json/version')
      if (r.ok) {
        endpoint = (await r.json()).webSocketDebuggerUrl
        break
      }
    } catch {}
    await sleep(300)
  }
  if (!endpoint) throw new Error('Desktop WebView CDP unavailable')
  browser = await chromium.connectOverCDP(endpoint)
  const ctx = browser.contexts()[0]
  let page
  for (let i = 0; i < 120; i++) {
    page = ctx.pages().find((p) => p.url().includes('tauri.localhost'))
    if (page) break
    await sleep(250)
  }
  if (!page) throw new Error('Main webview unavailable')
  page.on('pageerror', (e) => report.errors.push(e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') report.errors.push(msg.text())
  })
  page.setDefaultTimeout(25000)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.car-card').first().waitFor({ timeout: 120000 })
  await page.locator('.splash-overlay').waitFor({ state: 'hidden' })
  const nav = async (i) => {
    await page
      .locator('#mainNavSeg button')
      .nth(i - 1)
      .click()
    await page.waitForTimeout(350)
  }
  async function action(title, fn) {
    await fn()
    report.actions.push(title)
  }
  async function inspect(label, w, h) {
    await page.waitForTimeout(500)
    await page.locator('.page.active img').evaluateAll(async (imgs) => {
      await Promise.all(imgs.map((im) => im.decode().catch(() => {})))
    })
    const info = await page.evaluate(() => {
      const active = document.querySelector('.page.active'),
        d = document.documentElement,
        W = innerWidth
      const shown = (e) =>
        !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
      const label = (e) =>
        (e.getAttribute('aria-label') || e.title || e.textContent || e.tagName)
          .trim()
          .slice(0, 55)
      const bars = [...document.querySelectorAll('.topbar button')].filter(
        shown,
      )
      const occluded = bars
        .filter((e) => {
          const b = e.getBoundingClientRect(),
            top = document.elementFromPoint(
              b.x + b.width / 2,
              b.y + b.height / 2,
            )
          return !e.contains(top)
        })
        .map(label)
      const buttons = [
        ...active.querySelectorAll('button,input,select,textarea'),
      ].filter(shown)
      const stray = buttons
        .filter((e) => {
          const b = e.getBoundingClientRect()
          return b.right > W + 1 || b.left < -1
        })
        .map(label)
      const obscured = buttons
        .filter((e) => {
          const r = e.getBoundingClientRect(),
            x = r.x + r.width / 2,
            y = r.y + r.height / 2
          if (x < 0 || x >= W || y < 0 || y >= innerHeight) return false
          for (let p = e.parentElement; p; p = p.parentElement) {
            const style = getComputedStyle(p),
              pr = p.getBoundingClientRect()
            if (
              (['auto', 'hidden', 'scroll', 'clip'].includes(style.overflowY) &&
                (y < pr.top || y > pr.bottom)) ||
              (['auto', 'hidden', 'scroll', 'clip'].includes(style.overflowX) &&
                (x < pr.left || x > pr.right))
            )
              return false
          }
          const hit = document.elementFromPoint(x, y)
          return (
            hit &&
            !e.contains(hit) &&
            !(
              e.type === 'checkbox' &&
              hit.closest('label') === e.closest('label')
            ) &&
            getComputedStyle(e).pointerEvents !== 'none' &&
            !e.disabled
          )
        })
        .map(label)
      return {
        theme: d.dataset.theme,
        viewport: [W, innerHeight],
        docWidth: d.scrollWidth,
        docHeight: d.scrollHeight,
        overflow: d.scrollWidth - W,
        stray,
        obscured,
        occluded,
        broken: [...active.querySelectorAll('img')]
          .filter((im) => !im.complete || im.naturalWidth === 0)
          .map((im) => im.alt),
        view: active.id,
        buttons: buttons.length,
      }
    })
    report.pages.push({ label, ...info })
    assert.deepEqual(info.viewport, [w, h])
    assert.equal(info.theme, label.endsWith('-dark') ? 'dark' : 'light')
    await page.screenshot({
      path: path.join(out, label + '-' + w + 'x' + h + '.png'),
      timeout: 30000,
    })
    if (
      info.overflow > 0 ||
      info.broken.length ||
      info.occluded.length ||
      info.stray.length ||
      info.obscured.length
    )
      report.issues.push({ label, info })
  }
  const client = await ctx.newCDPSession(page)
  await page.emulateMedia({ colorScheme:'light' })
  const motionOnly=process.argv.includes('--motion-only')
  if(motionOnly) report.motion=await checkMotion(page)
  for (const [w, h] of motionOnly ? [] : [
    [1440, 900],
    [1024, 768],
    [900, 720],
  ]) {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await nav(1)
    await inspect('01', w, h)
    if (w === 1440) {
      await action('检索真实车辆', async () => {
        const box = page
          .locator(
            '#page-m01 input[type=search],#page-m01 input[placeholder*=搜索]',
          )
          .first()
        await box.fill('Civic')
        await page.waitForTimeout(550)
        if (!(await page.locator('.car-card').count())) throw Error('no Civic')
        await box.fill('')
      })
      await action('打开已保存工程', async () => {
        await page
          .getByRole('button', { name: '打开工程', exact: true })
          .click()
        await page.locator('.fl-project-list button').first().click()
        await page.locator('#page-m02.active').waitFor()
      })
    }
    for (const i of [2, 3, 4, 5, 6]) {
      await nav(i)
      if (i === 2)
        await page
          .locator('.art-slot img')
          .first()
          .waitFor({ timeout: 12000 })
          .catch(() => {})
      if (w === 1440 && i === 2) {
        const recover = page.getByRole('button', {
          name: '从当前立绘提取五色',
          exact: true,
        })
        if (await recover.isVisible()) {
          await recover.click()
          await recover.waitFor({ state: 'hidden' })
          report.actions.push('从已绑定的旧工程立绘提取五色')
        }
      }
      if (i === 3) {
        if (w === 1440) {
          const metrics = page.getByRole('group', {name:'生成指标'})
          await metrics.locator('[data-pixel-match][data-readback="independent_readback"]').waitFor({timeout:30000})
          report.generationMetrics = await metrics.innerText()
          const fit = page
            .locator('#page-m03')
            .getByRole('button', { name: '适屏', exact: true })
          if ((await fit.isVisible()) && (await fit.isEnabled()))
            await fit.click()
        }
        await page.waitForTimeout(1100)
      }
      if (w === 1440 && i === 4) {
        const bounds = await page.evaluate(async () => {
          const { body } = await window.__TAURI_INTERNALS__.invoke('http_json', { method: 'GET', path: '/capabilities' })
          const budget = body.module_c.budget
          return Array.isArray(budget) ? budget : [budget.min, budget.max]
        })
        const slider = page.getByRole('slider', {name:'图标层数上限'})
        assert.deepEqual(await slider.evaluate(e => [+e.min,+e.max]), bounds)
        await slider.focus()
        await slider.press('Home')
        await slider.press('End')
        await slider.press('ArrowRight')
        assert.equal(Number(await slider.inputValue()), bounds[1])
        await page.getByRole('button', {name:'恢复推荐预算'}).click()
        report.markBudget = bounds
        await action('正式窗口 CPU 字标生成及实包回读', async () => {
          const mark = page.locator('#page-m04')
          await mark
            .getByRole('button', { name: '键盘打字', exact: true })
            .click()
          await mark.getByRole('button', { name: 'CPU', exact: true }).click()
          await mark.getByRole('textbox', { name: '字标文字' }).fill('E')
          await mark
            .getByRole('button', { name: '开始生成', exact: true })
            .click()
          await mark
            .getByRole('button', { name: '320px', exact: true })
            .waitFor({ timeout: 120000 })
          await mark.getByRole('button', { name: '320px', exact: true }).click()
        })
      }
      if (i === 5) {
        await page.waitForFunction(() => {
          const tiles = [...document.querySelectorAll('#page-m05 .exp-thumb')];
          return tiles.length >= 2 && tiles.every(t => {
            const im = t.querySelector('img'); return im?.complete && im.naturalWidth > 0;
          });
        }, null, {timeout:60000});
      }
      if (w === 1440 && i === 6) {
        await action('04 带源进入 06 直接查看已生成图层', async () => {
          await nav(4)
          await page
            .locator('#page-m04')
            .getByRole('button', { name: '进入编辑', exact: true })
            .click()
          await page.locator('#page-m06.active').waitFor()
          await page
            .locator('#page-m06 .stage-corner.tl')
            .filter({ hasText: '模块 C 产物' })
            .waitFor()
          await page.waitForFunction(
            () =>
              document
                .querySelector('#page-m06 .ed-svg-stage image')
                ?.getAttribute('href')
                ?.startsWith('blob:'),
            null,
            { timeout: 30000 },
          )
        })
      }
      await inspect('0' + i, w, h)
    }
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await inspect('settings', w, h)
    if (w === 1440) {
      await action('主题双向同步', async () => {
        await page.getByRole('button', { name: '夜间', exact: true }).click()
        await page.waitForFunction(
          () => document.documentElement.dataset.theme === 'dark',
        )
        await page.getByRole('button', { name: '切换到日间主题' }).click()
        await page.waitForFunction(
          () => document.documentElement.dataset.theme === 'light',
        )
        await page
          .getByRole('button', { name: '跟随系统', exact: true })
          .click()
      })
      await action('安全层数联动设置', async () => {
        const n = page.getByRole('spinbutton', { name: '单面安全层数上限' })
        await n.fill('1800')
        await n.press('Enter')
        if (
          (await page
            .getByRole('slider', { name: '安全层数' })
            .inputValue()) !== '1800'
        )
          throw Error('slider')
        await n.fill('3000')
        await n.press('Enter')
      })
      await action('顶栏队列抽屉', async () => {
        await page.locator('.queue-toggle-btn').click()
        await page.getByRole('region', { name: '生图任务队列' }).waitFor()
        await page.keyboard.press('Escape')
      })
    }
    await page.getByRole('button', { name:'夜间', exact:true }).click()
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
    await inspect('settings-dark', w, h)
    for (let i = 1; i <= 6; i++) {
      await nav(i)
      await inspect('0' + i + '-dark', w, h)
    }
    await page.getByRole('button', { name:'设置', exact:true }).click()
    await page.getByRole('button', { name:'日间', exact:true }).click()
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  }
  if (process.argv.includes('--queue-check')) {
    const call = (method, url, body) =>
      page.evaluate(
        async ({ method, url, body }) => {
          const r = await window.__TAURI_INTERNALS__.invoke('http_json', {
            method,
            path: url,
            body,
          })
          if (r.status >= 400) throw Error(JSON.stringify(r.body))
          return r.body
        },
        { method, url, body },
      )
    await nav(3)
    const studio = page.locator('#page-m03')
    await studio.getByRole('button', { name: '性能档', exact: true }).click()
    const initial = await call('GET', '/jobs')
    await studio.getByRole('button', { name: '开始生成', exact: true }).click()
    let now, running
    for (let i = 0; i < 40; i++) {
      now = await call('GET', '/jobs')
      running = now.find(
        (j) =>
          j.status === 'running' && !initial.some((old) => old.id === j.id),
      )
      if (running) break
      await sleep(450)
    }
    if (!running) throw Error('03 未产生实际运行任务')
    const a = await call('POST', '/jobs', {
      asset_id: running.asset,
      capacity: 800,
      mode: 'performance',
      request_id: 'qa-queue-a-' + Date.now(),
    })
    const b = await call('POST', '/jobs', {
      asset_id: running.asset,
      capacity: 800,
      mode: 'performance',
      request_id: 'qa-queue-b-' + Date.now(),
    })
    await page.locator('.queue-toggle-btn').click()
    const entry = (id) =>
      page.locator('.fl-job').filter({ hasText: id.slice(0, 7) })
    await entry(b.id).getByRole('button', { name: '插队' }).click()
    let ranks
    for (let attempt = 0; attempt < 40; attempt++) {
      const reordered = await call('GET', '/jobs')
      ranks = [b.id,a.id].map(id=>reordered.find(j=>j.id===id).rank)
      if (ranks[0] < ranks[1]) break
      await sleep(150)
    }
    if (ranks[0] >= ranks[1]) throw Error('插队顺序不符')
    report.reordered = { first:b.id, second:a.id, ranks }
    await entry(a.id).getByRole('button', { name: '移出' }).click()
    await entry(b.id).getByRole('button', { name: '移出' }).click()
    await entry(running.id)
      .getByRole('button', { name: '中止', exact: true })
      .click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: '中止任务' })
      .click()
    let final = []
    for (let i = 0; i < 80; i++) {
      final = await call('GET', '/jobs')
      if (
        [running.id, a.id, b.id].every(
          (id) => final.find((j) => j.id === id)?.status === 'cancelled',
        )
      )
        break
      await sleep(450)
    }
    report.queue = [running.id, a.id, b.id].map((id) => ({
      id,
      status: final.find((j) => j.id === id)?.status,
    }))
    if (!report.queue.every((j) => j.status === 'cancelled'))
      throw Error('队列未确认中止')
    report.actions.push(
      '03 提交后自动预览、顶栏插队、移出等待项、中止运行中任务',
    )
  }
  if (process.argv.includes('--open-folder-check')) {
    await nav(5)
    await action('从最近导出打开已核验的资源管理器目录', async () => {
      const rejected = await page.evaluate(async () => {
        try {
          await window.__TAURI_INTERNALS__.invoke('open_export_folder', {folder:'C:\\Windows'})
          return false
        } catch { return true }
      })
      assert.equal(rejected,true)
      const existing = await explorerWindows()
      const entry = page.getByRole('list',{name:'最近导出记录'}).getByRole('listitem').first()
      const label = await entry.innerText()
      assert.ok(label.includes('层') && label.includes('已归档'))
      await entry.getByRole('button',{name:'打开目录'}).click()
      let opened
      for (let attempt = 0; attempt < 12 && !opened; attempt++) {
        await sleep(300)
        opened = (await explorerWindows()).find(({folder}) => {
          const relative = path.relative(dataDir,folder)
          return /^(project|face)-exports[\\/]/.test(relative) && /^[a-f0-9]{64}$/.test(path.basename(folder))
        })
      }
      assert.ok(opened,'资源管理器未显示本轮隔离导出目录')
      report.openedFolder = opened.folder
      if (!existing.some(w => w.handle === opened.handle)) {
        const safeHandle = Number(opened.handle)
        assert.ok(Number.isSafeInteger(safeHandle))
        const command = '$s=New-Object -ComObject Shell.Application;foreach($w in $s.Windows()){if($w.HWND -eq '+safeHandle+' -and $w.LocationURL -eq ([uri]$env:FORMLOOM_TEST_FOLDER).AbsoluteUri){$w.Quit()}}'
        await runFile('powershell.exe',['-NoProfile','-Command',command],{windowsHide:true,env:{...process.env,FORMLOOM_TEST_FOLDER:opened.folder}})
      }
    })
  }
  await client.detach()
  if (report.errors.length || report.issues.length)
    throw Error('窗口布局、图片或控制台检查未通过，请查看 audit.json')
  report.complete = true
} catch (e) {
  report.fatal = String(e.stack ?? e)
  process.exitCode = 1
} finally {
  await writeFile(path.join(out, 'audit.json'), JSON.stringify(report, null, 2))
  console.log(
    JSON.stringify({
      pages: report.pages.length,
      actions: report.actions,
      errors: report.errors,
      issues: report.issues.map((x) => x.label),
      fatal: report.fatal,
    }),
  )
  try {
    await browser?.close()
  } catch {}
  if (host.exitCode === null) host.kill()
}
