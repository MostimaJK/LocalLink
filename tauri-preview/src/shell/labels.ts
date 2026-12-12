import languageSource from '../../../desktop/src/js/i18n.js?raw'
import type { Locale } from './bridge'

const catalogSource = /\bcatalog:\s*(\{[\s\S]*?\n\}),\s*locale:/.exec(languageSource)?.[1]
if (!catalogSource) throw new Error('The original LocalLink translation catalog could not be read')
const catalog: Record<string, Partial<Record<Locale, string>>> = JSON.parse(catalogSource)

export function label(locale: Locale, key: string) {
  return catalog[key]?.[locale] ?? catalog[key]?.['zh-Hant'] ?? key
}

export function words(locale: Locale, traditional: string, simplified: string, english: string) {
  if (locale === 'zh-Hant') return traditional
  if (locale === 'zh-Hans') return simplified
  return english
}
