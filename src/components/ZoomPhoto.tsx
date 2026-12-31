'use client'

import { PointerEvent, useCallback, useEffect, useRef } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { imgUrl, retryImage } from '@/lib/photo'
import { IconMinus, IconPlus } from './ui'

const MAX = 6
const STEP = 1.5 // Knöpfe und Tasten + und −
const TAP = 2.5 // Stufe beim Doppeltippen
const PHONE_PIXELS = 50e6 // grössere Dateien sprengen am Handy den Speicher, dort bleibt die Vorschau

interface Props {
  id: string
  alt: string
  width?: number
  height?: number
  /** darf die Person die Datei in voller Grösse laden? Dann wird es beim Hineinzoomen scharf */
  full: boolean
  go: (d: 1 | -1) => void
}

/**
 * Bild der grossen Ansicht: zwei Finger, Doppeltippen, Mausrad oder + und − vergrössern, ein Finger
 * verschiebt, und ohne Vergrösserung blättert Wischen. Mit `key={id}` einsetzen, dann beginnt jedes Bild neu.
 */
export function ZoomPhoto({ id, alt, width, height, full, go }: Props) {
  const { t } = useLang()
  const img = useRef<HTMLImageElement>(null)
  const view = useRef({ s: 1, x: 0, y: 0 })
  const points = useRef(new Map<number, { x: number; y: number }>())
  const from = useRef({ s: 1, x: 0, y: 0, px: 0, py: 0, dist: 0 }) // Stand beim Aufsetzen des letzten Fingers
  const many = useRef(false) // in dieser Geste waren zwei Finger im Spiel
  const tap = useRef({ t: 0, x: 0, y: 0 })
  const sharp = useRef<{ timer?: ReturnType<typeof setTimeout>; loader?: HTMLImageElement }>({})

  /** Schärfere Datei holen, erst wenn die Vergrösserung einen Moment steht. */
  const sharpen = useCallback(() => {
    const pixels = (width || 0) * (height || 0)
    if (!full || sharp.current.loader) return
    if (window.matchMedia('(pointer: coarse)').matches && (!pixels || pixels > PHONE_PIXELS)) return
    clearTimeout(sharp.current.timer)
    sharp.current.timer = setTimeout(() => {
      if (view.current.s < 1.3) return
      const loader = new Image()
      sharp.current.loader = loader
      loader.src = `/api/download/${id}`
      loader.decode().then(() => {
        const el = img.current
        if (!el) return
        // Die grössere Datei soll nur schärfer sein, nicht mehr Platz nehmen
        el.style.width = `${el.offsetWidth}px`
        el.style.height = `${el.offsetHeight}px`
        el.src = loader.src
      }, () => {})
    }, 350)
  }, [full, height, id, width])

  /** Setzt Vergrösserung und Lage; der Bildrand bleibt ausserhalb des Fensters, wo das Bild grösser ist. */
  const place = useCallback(
    (s: number, x: number, y: number) => {
      const el = img.current
      if (!el) return
      const box = el.getBoundingClientRect()
      const cx = box.left + box.width / 2 - view.current.x
      const cy = box.top + box.height / 2 - view.current.y
      s = Math.min(MAX, Math.max(1, s))
      const fit = (t: number, c: number, size: number, room: number) => (size <= room ? 0 : Math.min(size / 2 - c, Math.max(room - c - size / 2, t)))
      view.current = { s, x: s === 1 ? 0 : fit(x, cx, el.offsetWidth * s, window.innerWidth), y: s === 1 ? 0 : fit(y, cy, el.offsetHeight * s, window.innerHeight) }
      el.style.transform = s === 1 ? '' : `translate(${view.current.x}px, ${view.current.y}px) scale(${s})`
      el.toggleAttribute('data-zoomed', s > 1)
      if (s >= 1.3) sharpen()
    },
    [sharpen]
  )

  /** Vergrössert so, dass die Stelle, die bei `px, py` lag, danach bei `x, y` liegt. */
  const zoomAt = useCallback(
    (s: number, px: number, py: number, base = view.current, x = px, y = py) => {
      const box = img.current!.getBoundingClientRect()
      const cx = box.left + box.width / 2 - view.current.x
      const cy = box.top + box.height / 2 - view.current.y
      s = Math.min(MAX, Math.max(1, s))
      place(s, x - cx - ((px - cx - base.x) / base.s) * s, y - cy - ((py - cy - base.y) / base.s) * s)
    },
    [place]
  )

  useEffect(() => {
    const el = img.current!
    // Von Hand angemeldet, weil React Rad-Ereignisse nicht aufhalten kann und sonst die Seite mitzoomt
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      zoomAt(view.current.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    const resize = () => {
      el.style.width = el.style.height = ''
      place(1, 0, 0)
    }
    window.addEventListener('resize', resize)
    const s = sharp.current
    return () => {
      el.removeEventListener('wheel', wheel)
      window.removeEventListener('resize', resize)
      clearTimeout(s.timer)
      if (s.loader) s.loader.src = '' // laufendes Laden abbrechen
    }
  }, [place, zoomAt])

  /** Eine Stufe grösser oder kleiner, um die Mitte des Fensters. */
  const step = useCallback((f: number) => zoomAt(view.current.s * f < 1.05 ? 1 : view.current.s * f, window.innerWidth / 2, window.innerHeight / 2), [zoomAt])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return
      if (e.key === '+' || e.key === '=') step(STEP)
      else if (e.key === '-') step(1 / STEP)
      else if (e.key === '0') place(1, 0, 0)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [place, step])

  const middle = () => {
    const [a, b] = [...points.current.values()]
    return b ? { px: (a.x + b.x) / 2, py: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) } : { px: a.x, py: a.y, dist: 0 }
  }
  const rebase = () => (from.current = { ...view.current, ...middle() })

  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (points.current.size >= 2) return
    img.current!.setPointerCapture(e.pointerId)
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    many.current = points.current.size > 1
    rebase()
  }
  const move = (e: PointerEvent) => {
    if (!points.current.has(e.pointerId)) return
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const f = from.current
    const m = middle()
    if (points.current.size === 2) zoomAt((f.s * m.dist) / Math.max(1, f.dist), f.px, f.py, f, m.px, m.py)
    else if (f.s > 1) place(f.s, f.x + m.px - f.px, f.y + m.py - f.py)
  }
  const up = (e: PointerEvent) => {
    if (!points.current.delete(e.pointerId)) return
    if (points.current.size) return void rebase()
    if (view.current.s < 1.05) place(1, 0, 0)
    if (many.current || e.type === 'pointercancel') return
    const dx = e.clientX - from.current.px
    const dy = e.clientY - from.current.py
    if (Math.hypot(dx, dy) < 10) {
      const last = tap.current
      const twice = e.timeStamp - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40
      tap.current = twice ? { t: 0, x: 0, y: 0 } : { t: e.timeStamp, x: e.clientX, y: e.clientY }
      if (twice) view.current.s > 1 ? place(1, 0, 0) : zoomAt(TAP, e.clientX, e.clientY)
    } else if (view.current.s === 1 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1)
  }

  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={img}
        className="photo zoomable"
        src={imgUrl(id, 'preview')}
        alt={alt}
        width={width}
        height={height}
        draggable={false}
        onError={retryImage}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      />
      <div className="zoomer">
        <button className="glass fround" aria-label={t.zoomIn} title={`${t.zoomIn} (+)`} onClick={() => step(STEP)}>
          <IconPlus size={18} />
        </button>
        <button className="glass fround" aria-label={t.zoomOut} title={`${t.zoomOut} (−)`} onClick={() => step(1 / STEP)}>
          <IconMinus size={18} />
        </button>
      </div>
    </>
  )
}
