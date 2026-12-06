// The document, splash and app must agree before the window becomes visible.
(() => {
  const root = document.documentElement
  const host = window.__FORMLOOM_BOOT_THEME__ || {}
  let legacy
  let current
  try { legacy = JSON.parse(localStorage.getItem('formloom.settings') || '{}').theme } catch {}
  try { current = sessionStorage.getItem('formloom.window-theme') } catch {}
  const valid = value => value === 'dark' || value === 'light' || value === 'system'
  const mode = [current, host.mode, legacy].find(valid) || 'system'
  const os = host.system || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  const tone = mode === 'system' ? os : mode
  if (host.system) root.dataset.hostTheme = host.system
  root.dataset.themeMode = mode
  root.dataset.theme = tone
  root.style.colorScheme = tone
  root.style.backgroundColor = 'var(--bg-base, ' + (tone === 'dark' ? '#0B0C0E' : '#F1F2F4') + ')'
})()
