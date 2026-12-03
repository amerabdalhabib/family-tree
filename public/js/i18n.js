// Minimal i18n: JSON dictionaries in /locales, English as fallback, Intl for numbers and dates.
export const LANGS = [
  { code: 'en', name: 'English' },
  { code: 'bn', name: 'বাংলা' },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'ur', name: 'اردو', rtl: true },
  { code: 'ar', name: 'العربية', rtl: true },
  { code: 'zh', name: '中文' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'pt', name: 'Português' },
  { code: 'ru', name: 'Русский' },
  { code: 'id', name: 'Bahasa Indonesia' },
];

let lang = 'en', dict = {}, en = {};
const cache = {};

async function load(code) {
  if (!cache[code]) cache[code] = fetch(`/locales/${code}.json`).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
  return cache[code];
}

export function detectLang() {
  try { const s = localStorage.getItem('ft-lang'); if (s && LANGS.some(l => l.code === s)) return s; } catch {}
  for (const l of navigator.languages || [navigator.language || 'en']) {
    const c = String(l).toLowerCase().split('-')[0];
    if (LANGS.some(x => x.code === c)) return c;
  }
  return 'en';
}

export async function setLang(code) {
  if (!LANGS.some(l => l.code === code)) code = 'en';
  en = await load('en');
  dict = code === 'en' ? en : await load(code);
  lang = code;
  const root = document.documentElement;
  root.lang = code;
  root.dir = LANGS.find(l => l.code === code).rtl ? 'rtl' : 'ltr';
  try { localStorage.setItem('ft-lang', code); } catch {}
  applyStatic();
}

export const getLang = () => lang;

export function t(key, vars = {}) {
  const s = dict[key] ?? en[key] ?? key;
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
}

// Plurals: keys like people_one / people_other (plus few/many/two/zero where a language needs them).
export function tn(base, n, vars = {}) {
  const cat = new Intl.PluralRules(lang).select(n);
  const key = dict[`${base}_${cat}`] != null ? `${base}_${cat}` : dict[`${base}_other`] != null ? `${base}_other` : en[`${base}_${cat}`] != null ? `${base}_${cat}` : `${base}_other`;
  return t(key, { ...vars, n: fmtNum(n) });
}

export const fmtNum = n => new Intl.NumberFormat(lang).format(n);
export const fmtYear = y => (y ? new Intl.NumberFormat(lang, { useGrouping: false }).format(+y) : '');

export function relTime(ts) {
  const s = (ts - Date.now()) / 1000, a = Math.abs(s);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  if (a < 60) return t('just_now');
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 7 * 86400) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(ts).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });
}
export const fmtDate = ts => new Date(ts).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });

// Static markup: data-i18n (text), data-i18n-ph (placeholder), data-i18n-aria (aria-label + tooltip).
export function applyStatic(root = document) {
  root.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = t(e.dataset.i18n); });
  root.querySelectorAll('[data-i18n-ph]').forEach(e => { e.placeholder = t(e.dataset.i18nPh); });
  root.querySelectorAll('[data-i18n-aria]').forEach(e => { const v = t(e.dataset.i18nAria); e.setAttribute('aria-label', v); e.title = v; });
}
