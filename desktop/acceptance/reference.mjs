import { chromium } from 'playwright'
import path from 'node:path'
import { mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
const [html, output] = process.argv.slice(2)
if (!html || !output)
  throw Error('Usage: node acceptance/reference.mjs <approved-html> <output>')
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const p = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  })
  await p.route(/^https?:/, (r) => r.abort())
  await p.goto(pathToFileURL(path.resolve(html)).href, {
    waitUntil: 'domcontentloaded',
  })
  await p.keyboard.press('Escape')
  for (let i = 1; i <= 6; i++) {
    await p
      .locator('#mainNavSeg button')
      .nth(i - 1)
      .click({ timeout: 10000 })
    await p.waitForTimeout(350)
    await p.screenshot({ path: path.join(output, '0' + i + '.png') })
  }
} finally {
  await browser.close()
}
