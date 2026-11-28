import fr from './fr.js';
import en from './en.js';

/**
 * Extensible locale registry.
 * Add new languages by importing a locale object and registering its ISO code here.
 */
export const LOCALES = {
  fr,
  en
};

/**
 * Detects the best matching supported locale from browser preferences.
 * Falls back to 'en' when no supported language matches.
 */
export function detectBrowserLocale() {
  const candidates = navigator.languages?.length
    ? navigator.languages
    : [navigator.language || 'en'];

  for (const raw of candidates) {
    const base = String(raw).toLowerCase().split(/[-_]/)[0];
    if (LOCALES[base]) {
      return base;
    }
  }
  return 'en';
}

export function resolveLocale(setting) {
  if (!setting || setting === 'auto') {
    return detectBrowserLocale();
  }
  return LOCALES[setting] ? setting : detectBrowserLocale();
}

export function getDictionary(setting) {
  const resolved = resolveLocale(setting);
  return LOCALES[resolved];
}
