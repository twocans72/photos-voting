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
export const CATEGORIES = ['album', 'year', 'country', 'place', 'tag', 'person', 'camera', 'lens', 'by', 'level', 'fav'] as const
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
      return [String(own.mine[p.id] || 0)]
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

const FILL = 60

/**
 * Freitext: zuerst Fotos, bei denen der Text wörtlich in einem Wert steht
 * (Stichwort, Ort, Reise …), dann die ähnlichsten aus der Bildsuche. `similar`
 * ist deren Reihenfolge, null, solange oder falls es sie nicht gibt. Sie füllt nur
 * bis FILL auf, denn auch das unähnlichste Foto hat dort einen Rang.
 */
export function byText(photos: Found[], text: string, similar: string[] | null, words: (p: Found) => string[]): Found[] {
  const needles = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (needles.length === 0) return photos
  const rank = new Map((similar || []).map((id, i) => [id, i]))
  const scored: { p: Found; literal: boolean; rank: number }[] = []
  for (const p of photos) {
    const have = words(p).map((w) => w.toLowerCase())
    // Wortanfang genügt, mitten im Wort nicht: «Eis» meint nicht «Reise»
    const literal = needles.every((n) => have.some((w) => w.split(/[\s,/()-]+/).some((part) => part.startsWith(n))))
    if (literal || rank.has(p.id)) scored.push({ p, literal, rank: rank.get(p.id) ?? Infinity })
  }
  const max = Math.max(FILL, scored.filter((s) => s.literal).length)
  return scored.sort((a, b) => Number(b.literal) - Number(a.literal) || (a.rank === b.rank ? 0 : a.rank - b.rank)).slice(0, max).map((s) => s.p)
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
