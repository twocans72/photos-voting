export interface Photo {
  id: string
  w: number
  h: number
  date: string
  name: string
  by: string // von wem das Foto ist
  dl: boolean // darf heruntergeladen werden
  own: boolean // selbst hochgeladen
  /** nur bei Videos; `ready` = lässt sich abspielen */
  video?: { sec: number | null; ready: boolean }
  exif: {
    camera: string | null
    lens: string | null
    focal: number | null
    f: number | null
    exp: string | null
    iso: number | null
  }
}

/** Anzahl Stimmen je Stufe: [Na ja, Ganz gut, Gefällt mir, Sackstark] */
export type Counts = [number, number, number, number]
export type Stats = Record<string, Counts>

/** Index = Stufe (0 = unbewertet) */
export const EMOJI = ['', '🤷', '👍', '🤜🤛', '😍']

/** Dauer eines Videos: 0:07, 12:30, 1:02:03 */
export function clock(sec: number): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(sec / 3600)
  const m = Math.floor(sec / 60) % 60
  return `${h ? `${h}:${two(m)}` : m}:${two(sec % 60)}`
}

export function imgUrl(id: string, size: 'thumbnail' | 'preview' = 'thumbnail'): string {
  return `/api/proxy/thumbnail/${id}?size=${size}`
}

/**
 * onError für Bilder: Ein frisch hochgeladenes Foto hat in Immich noch keine
 * Vorschau, darum ein paarmal später nochmals versuchen.
 */
export function retryImage(e: { currentTarget: HTMLImageElement }) {
  const img = e.currentTarget
  const n = Number(img.dataset.tries || 0) + 1
  if (n > 8) return
  img.dataset.tries = String(n)
  const src = img.src.replace(/&r=\d+$/, '')
  setTimeout(() => {
    if (img.isConnected && img.src.replace(/&r=\d+$/, '') === src) img.src = `${src}&r=${n}`
  }, 1000 * n)
}

export function exifLine(p: Photo): string {
  const e = p.exif
  return [e.camera, e.lens, e.focal ? `${Math.round(e.focal)} mm` : null, e.f ? `f/${e.f}` : null, e.exp ? `${e.exp} s` : null, e.iso ? `ISO ${e.iso}` : null]
    .filter(Boolean)
    .join(' · ')
}

/**
 * Stufe eines Bildes auf der «Wand aller»: aus dem Schnitt aller Stimmen.
 * Das ist die Stufe, nach der gefiltert und gezählt wird.
 *
 * Mit `cap` kommt die Stufe für die Kachelgrösse heraus: Damit nicht irgendwann
 * alles gross ist, dürfen höchstens rund 12 % der Bilder die grösste Kachel
 * haben; der Rest davon wird eine Stufe kleiner gezeichnet.
 */
export function communityLevels(photos: Photo[], all: Stats, cap = false): Record<string, number> {
  const levels: Record<string, number> = {}
  const top: { id: string; score: number }[] = []
  for (const p of photos) {
    const c = all[p.id]
    const n = c ? c[0] + c[1] + c[2] + c[3] : 0
    if (!c || n === 0) {
      levels[p.id] = 0
      continue
    }
    const avg = (c[0] + 2 * c[1] + 3 * c[2] + 4 * c[3]) / n
    const level = avg >= 3.5 ? 4 : avg >= 2.6 ? 3 : avg >= 1.6 ? 2 : 1
    levels[p.id] = level
    if (level === 4) top.push({ id: p.id, score: avg * Math.log(n + 1) })
  }
  const max = Math.max(2, Math.ceil(photos.length * 0.12))
  if (cap && top.length > max) {
    top.sort((a, b) => b.score - a.score)
    for (const t of top.slice(max)) levels[t.id] = 3
  }
  return levels
}
