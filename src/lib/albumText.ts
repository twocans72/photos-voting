// Öffentliche Albumtexte. In Immich heissen Alben intern (z.B. photos_island);
// was die Website zeigt, wird im Admin pro Sprache gepflegt (title_de/_en,
// description_de/_en). Fehlt die englische Fassung, gilt die deutsche.

/** Präfix der Immich-Alben, die für die Website gedacht sind. */
export const PUBLISH_PREFIX = 'photos_'

export function isPublishable(immichName: string): boolean {
  return immichName.toLowerCase().startsWith(PUBLISH_PREFIX)
}

/** SQL-Spalten für die öffentlichen Texte eines Albums mit Alias `a`. */
export const ALBUM_TEXT_SQL = `COALESCE(NULLIF(a.title_de, ''), a.title) AS title,
  NULLIF(a.title_en, '') AS title_en,
  NULLIF(a.description_de, '') AS description,
  NULLIF(a.description_en, '') AS description_en`

/** Englisch, wenn gewünscht und vorhanden, sonst Deutsch. */
export function pick(lang: string, de: string | null | undefined, en: string | null | undefined): string {
  return (lang === 'en' && en ? en : de) || ''
}
