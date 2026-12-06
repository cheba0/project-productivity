export type Theme = 'light' | 'dark' | 'system'

const storageKey = 'tpu-metrics-theme'
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved === 'dark' || saved === 'system') return saved
  } catch {
    // The preference still works for this session when storage is unavailable.
  }
  return 'light'
}

let preference = readTheme()

function applyTheme() {
  const dark = preference === 'dark' || (preference === 'system' && systemTheme.matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}

export function getTheme() {
  return preference
}

export function selectTheme(theme: Theme) {
  preference = theme
  applyTheme()
  try {
    localStorage.setItem(storageKey, theme)
  } catch {
    // Keep the in-memory preference.
  }
}

applyTheme()
systemTheme.addEventListener('change', applyTheme)
