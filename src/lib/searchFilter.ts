import type { Photo } from './photo'

// Filterlogik der Suchseite, ohne Browser und Datenbank. Regeln wie im
// Photoflow-Viewer: Kategorien verknüpfen sich mit UND. Innerhalb einer
// Kategorie gilt ODER, bei Stichworten und Personen UND.

export interface Found extends Photo {
  day: string // Aufnahmetag am Aufnahmeort, JJJJ-MM-TT
  albums: number[]
  country: string | null
  place: string | null
  tags: string[]
  people: string[]
}

export interface SearchAlbum {
  id: number
  title: string
  title_en: string | null
  open: boolean
  /** ausgeschaltet; kommt nur beim Admin vor */
  hidden: boolean
}

/** Reihenfolge wie auf der Seite; die Schlüssel stehen auch in der Adresse. */
export const CATEGORIES = ['album', 'type', 'year', 'country', 'place', 'tag', 'person', 'camera', 'lens', 'by', 'level', 'fav'] as const
export type Category = (typeof CATEGORIES)[number]
const EVERY: Category[] = ['tag', 'person']

export interface Filters {
  text: string
  picked: Partial<Record<Category, string[]>>
  from: string
  to: string
}

export interface Own {
  mine: Record<string, number>
  favs: Set<string>
}

function valuesOf(p: Found, c: Category, own: Own): string[] {
  const one = (v: string | null) => (v ? [v] : [])
  switch (c) {
    case 'album':
      return p.albums.map(String)
    case 'type':
      return [p.video ? 'video' : 'photo']
    case 'year':
      return one(p.day.slice(0, 4))
    case 'country':
      return one(p.country)
    case 'place':
      return one(p.place)
    case 'tag':
      return p.tags
    case 'person':
      return p.people
    case 'camera':
      return one(p.exif.camera)
    case 'lens':
      return one(p.exif.lens)
    case 'by':
      return one(p.by)
    case 'level':
      return p.video ? [] : [String(own.mine[p.id] || 0)] // Videos haben keine Stimmen, auch nicht «unbewertet»
    case 'fav':
      return own.favs.has(p.id) ? ['1'] : []
  }
}

export interface Result {
  photos: Found[]
  /** Je Kategorie die Werte mit der Trefferzahl, die ein Klick darauf brächte. Gewählte stehen immer dabei. */
  counts: Record<Category, Map<string, number>>
}

export function search(photos: Found[], filters: Filters, own: Own): Result {
  const counts = Object.fromEntries(CATEGORIES.map((c) => [c, new Map((filters.picked[c] || []).map((v) => [v, 0]))])) as Result['counts']
  const active = CATEGORIES.filter((c) => filters.picked[c]?.length)
  const hits: Found[] = []
  for (const p of photos) {
    if ((filters.from && p.day < filters.from) || (filters.to && p.day > filters.to)) continue
    const failed = active.filter((c) => {
      const have = valuesOf(p, c, own)
      const want = filters.picked[c]!
      return !(EVERY.includes(c) ? want.every((v) => have.includes(v)) : want.some((v) => have.includes(v)))
    })
    if (failed.length === 0) hits.push(p)
    for (const c of CATEGORIES) {
      // Bei ODER zählt ein Wert, was er dazubrächte: die eigene Kategorie bleibt ausser Acht
      if (failed.length > 1 || (failed.length === 1 && (failed[0] !== c || EVERY.includes(c)))) continue
      for (const v of valuesOf(p, c, own)) counts[c].set(v, (counts[c].get(v) || 0) + 1)
    }
  }
  return { photos: hits, counts }
}

/** Ist das Gesuchte nirgends als Stichwort oder Ort bekannt, bleibt nur ein Vorschlag. */
const GUESSES = 12
/** Ab diesem Anteil gefundener Stichwort-Treffer kommt unter den ähnlichen fast nur noch Falsches. */
const ENOUGH = 0.75

// Füllwörter sagen nichts über das Bild: «Eisbär auf Scholle»
const FILLER = new Set('am an auf aus bei beim das dem den der des die ein eine einem einen einer für im in mit neben oder über um und unter vom von vor zu zum zur a and at by for from in near of on the to with'.split(' ').map(plain))

/** Kleinbuchstaben ohne Akzente und Umlautpunkte */
function plain(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/** Grob ohne Endung: Löwe, Löwen und Löwin werden gleich, ebenso Strand und Strände. */
const stem = (word: string) => word.replace(/^(.{3,}?)(innen|in|ern|er|en|e|n)$/, '$1')

/** Wortanfang genügt («Eis» findet «Eisbär», aber nicht «Reise»). */
function matches(needle: string, value: string): boolean {
  return plain(value)
    .split(/[\s,/()-]+/)
    .some((part) => part.startsWith(needle) || stem(part) === stem(needle))
}

/**
 * Freitext: Fotos, bei denen die gesuchten Wörter in einem Wert stehen (Stichwort,
 * Ort, Reise …), dazu ähnliche aus der Bildsuche. `similar` ist deren Reihenfolge,
 * null, solange oder falls es sie nicht gibt.
 *
 * Die Bildsuche ordnet nur, auch das unähnlichste Foto hat einen Rang. Wo die
 * Treffer aufhören, verraten die Fotos mit Stichworten: Dazu kommen nur Fotos ohne
 * Stichworte, die vor dem ersten unpassenden Foto stehen und bevor die meisten
 * passenden gefunden sind. Gemessen an echten Fotos, siehe docs/betrieb.md.
 * `guess` = nichts ist bekannt, die Fotos sind nur Vorschläge.
 */
export function byText(photos: Found[], text: string, similar: string[] | null, words: (p: Found) => string[]): { photos: Found[]; guess: boolean } {
  const all = plain(text).split(/[\s,]+/).filter(Boolean)
  if (all.length === 0) return { photos, guess: false }
  const asked = all.filter((w) => !FILLER.has(w))
  const byId = new Map(photos.map((p) => [p.id, p]))
  const ranked = (similar || []).flatMap((id) => byId.get(id) || [])
  const rank = new Map(ranked.map((p, i) => [p.id, i]))
  const place = (p: Found) => rank.get(p.id) ?? Infinity

  // Wörter, die nirgends stehen («Scholle»), beeinflussen nur die Reihenfolge
  const have = new Map(photos.map((p) => [p.id, words(p)]))
  const has = (p: Found, n: string) => have.get(p.id)!.some((w) => matches(n, w))
  const known = (asked.length ? asked : all).filter((n) => photos.some((p) => has(p, n)))
  const sure = known.length ? photos.filter((p) => known.every((n) => has(p, n))) : []
  if (sure.length === 0) return { photos: ranked.slice(0, GUESSES), guess: ranked.length > 0 }
  sure.sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)))

  const tagged = (p: Found, n: string) => p.tags.some((t) => matches(n, t))
  const motifs = known.filter((n) => photos.some((p) => tagged(p, n)))
  if (motifs.length === 0) return { photos: sure, guess: false } // nur Ort, Reise, Kamera …
  const rest = known.filter((n) => !motifs.includes(n))
  const wrong = ranked.findIndex((p) => p.tags.length > 0 && !motifs.some((n) => tagged(p, n)))
  const miss = wrong < 0 ? ranked.length : wrong
  const end = Math.min(miss, place(sure[Math.ceil(sure.length * ENOUGH) - 1]))
  // Steht vor dem ersten unpassenden kein passendes, versteht die Bildsuche das Wort nicht
  const more = place(sure[0]) < miss ? ranked.slice(0, end).filter((p) => p.tags.length === 0 && rest.every((n) => has(p, n))) : []
  return { photos: Array.from(new Set([...sure, ...more])), guess: false }
}

export const NO_FILTERS: Filters = { text: '', picked: {}, from: '', to: '' }

export function toggle(f: Filters, c: Category, value: string): Filters {
  const cur = f.picked[c] || []
  return { ...f, picked: { ...f.picked, [c]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value] } }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

export function fromQuery(query: string): Filters {
  const q = new URLSearchParams(query)
  const picked: Filters['picked'] = {}
  for (const c of CATEGORIES) {
    const values = Array.from(new Set(q.getAll(c).filter(Boolean)))
    if (values.length) picked[c] = values
  }
  const day = (k: string) => (DAY.test(q.get(k) || '') ? q.get(k)! : '')
  return { text: (q.get('q') || '').trim().slice(0, 200), picked, from: day('from'), to: day('to') }
}

export function toQuery(f: Filters): string {
  const q = new URLSearchParams()
  if (f.text) q.set('q', f.text)
  for (const c of CATEGORIES) for (const v of f.picked[c] || []) q.append(c, v)
  if (f.from) q.set('from', f.from)
  if (f.to) q.set('to', f.to)
  const s = q.toString()
  return s ? `?${s}` : ''
}
