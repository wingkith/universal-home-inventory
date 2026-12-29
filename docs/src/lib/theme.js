/**
 * theme.js — Day/Night/System mode & 5 curated harmonious colour schemes.
 * Persists user preference in localStorage and syncs PWA <meta name="theme-color">.
 */

export const THEME_STORAGE_KEY = 'uhi_v2_theme_prefs';

export const THEME_MODES = [
  { id: 'system', label: '跟隨系統', desc: '自動配合裝置日間／夜間設定' },
  { id: 'light', label: '日間模式', desc: '明亮溫潤，日間廚房／超市清晰易睇' },
  { id: 'dark', label: '夜間模式', desc: '低眩光深色護眼，夜晚點貨唔刺眼' },
];

export const COLOR_SCHEMES = [
  {
    id: 'sage',
    label: '森綠無印',
    desc: '溫潤亞麻 × 森林鼠尾草綠',
    swatchLight: '#346E5A',
    swatchDark: '#52B793',
    themeColorLight: '#346E5A',
    themeColorDark: '#161C19',
  },
  {
    id: 'ocean',
    label: '海岸藍調',
    desc: '清透晨霧 × 北歐峽灣藍',
    swatchLight: '#266391',
    swatchDark: '#5CA5DC',
    themeColorLight: '#266391',
    themeColorDark: '#131920',
  },
  {
    id: 'terracotta',
    label: '暖陶焙茶',
    desc: '奶油白 × 溫潤陶土棕橘',
    swatchLight: '#A04E2C',
    swatchDark: '#DE8257',
    themeColorLight: '#A04E2C',
    themeColorDark: '#1C1715',
  },
  {
    id: 'amber',
    label: '蜂蜜暖陽',
    desc: '暖米紙 × 琥珀金黃',
    swatchLight: '#A66F1A',
    swatchDark: '#E5AE4E',
    themeColorLight: '#A66F1A',
    themeColorDark: '#1B1813',
  },
  {
    id: 'rose',
    label: '櫻陶暮色',
    desc: '柔和米白 × 乾燥玫瑰紅',
    swatchLight: '#9F4054',
    swatchDark: '#DE7B90',
    themeColorLight: '#9F4054',
    themeColorDark: '#1C1518',
  },
];

const VALID_MODES = new Set(THEME_MODES.map((m) => m.id));
const VALID_SCHEMES = new Set(COLOR_SCHEMES.map((s) => s.id));

export function normalizeThemePrefs(raw = {}) {
  const mode = VALID_MODES.has(raw.mode) ? raw.mode : 'system';
  const scheme = VALID_SCHEMES.has(raw.scheme) ? raw.scheme : 'sage';
  return { mode, scheme };
}

export function loadThemePrefs() {
  if (typeof localStorage === 'undefined') return { mode: 'system', scheme: 'sage' };
  try {
    const parsed = JSON.parse(localStorage.getItem(THEME_STORAGE_KEY) || '{}');
    return normalizeThemePrefs(parsed);
  } catch {
    return { mode: 'system', scheme: 'sage' };
  }
}

export function saveThemePrefs(prefs) {
  const clean = normalizeThemePrefs(prefs);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(clean));
  }
  return clean;
}

export function resolveEffectiveMode(mode, prefersDark = false) {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

export function applyThemeToDocument(prefs) {
  const clean = normalizeThemePrefs(prefs);
  if (typeof document === 'undefined') return clean;

  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const effective = resolveEffectiveMode(clean.mode, prefersDark);

  const root = document.documentElement;
  root.setAttribute('data-theme', effective);
  root.setAttribute('data-scheme', clean.scheme);
  root.style.colorScheme = effective;

  const schemeMeta = COLOR_SCHEMES.find((s) => s.id === clean.scheme) || COLOR_SCHEMES[0];
  const metaEl = document.querySelector('meta[name="theme-color"]');
  if (metaEl) {
    metaEl.setAttribute(
      'content',
      effective === 'dark' ? schemeMeta.themeColorDark : schemeMeta.themeColorLight
    );
  }
  return { ...clean, effective };
}
