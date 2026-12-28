import type { Lang } from './i18n'

// Immich kennt Länder nur mit englischem Namen. Der Browser kann sie übersetzen,
// braucht dafür aber das Länderkürzel: Das sucht die Tabelle über den englischen Namen.
const ALIASES: Record<string, string> = {
  'United States of America': 'US',
  'Czech Republic': 'CZ',
  Turkey: 'TR',
  'Russian Federation': 'RU',
  'Macedonia, the former Yugoslav Republic of': 'MK',
  'North Macedonia': 'MK',
  'Bosnia and Herzegovina': 'BA',
  'Svalbard and Jan Mayen': 'SJ',
  "Côte d'Ivoire": 'CI',
  'Hong Kong': 'HK',
  Macau: 'MO',
  Myanmar: 'MM',
}
let codes: Map<string, string> | null = null

export function countryName(english: string, lang: Lang): string {
  if (lang === 'en') return english
  try {
    if (!codes) {
      codes = new Map(Object.entries(ALIASES))
      const en = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
      for (let a = 65; a <= 90; a++) {
        for (let b = 65; b <= 90; b++) {
          const code = String.fromCharCode(a, b)
          const name = en.of(code)
          if (name && !codes.has(name)) codes.set(name, code)
        }
      }
    }
    const code = codes.get(english)
    return (code && new Intl.DisplayNames(['de-CH', 'de'], { type: 'region' }).of(code)) || english
  } catch {
    return english
  }
}
