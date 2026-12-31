'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { Photo } from '@/lib/photo'
import { useDownloads } from './Downloads'
import { IconClose, IconDownload, IconOut } from './ui'

export interface Selection {
  /** Auswahl läuft: Antippen wählt aus, statt zu bewerten oder zu öffnen */
  active: boolean
  ids: Set<string>
  /** gewählte Bilder in der Reihenfolge der Ansicht */
  chosen: Photo[]
  /** darf hier überhaupt jemand etwas herunterladen? */
  possible: boolean
  pick: (id: string, range: boolean) => void
  start: () => void
  /** alles, was wählbar ist, ist gewählt */
  full: boolean
  /** wählt alles, oder nichts mehr, wenn schon alles gewählt ist */
  all: () => void
  clear: () => void
}

/** Auswahl zum Herunterladen, wie in der Timeline. Wählbar ist nur, was heruntergeladen werden darf. */
export function useSelection(photos: Photo[], blocked: boolean): Selection {
  const [ids, setIds] = useState<Set<string>>(new Set())
  const [started, setStarted] = useState(false)
  const last = useRef<string | null>(null)
  const own = useMemo(() => photos.filter((p) => p.dl), [photos])
  // Was ein Filter ausblendet, zählt nicht mit
  const chosen = useMemo(() => own.filter((p) => ids.has(p.id)), [own, ids])
  const active = started || chosen.length > 0

  const clear = useCallback(() => {
    setIds(new Set())
    setStarted(false)
    last.current = null
  }, [])
  const pick = (id: string, range: boolean) => {
    const to = own.findIndex((p) => p.id === id)
    if (to < 0) return
    const from = range ? own.findIndex((p) => p.id === last.current) : -1
    setIds((old) => {
      const next = new Set(old)
      if (from >= 0) own.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((p) => next.add(p.id))
      else if (!next.delete(id)) next.add(id)
      return next
    })
    last.current = id
  }

  const full = own.length > 0 && chosen.length === own.length
  const all = () => {
    setIds(full ? new Set() : new Set(own.map((p) => p.id)))
    setStarted(true) // nach «Alle abwählen» geht die Auswahl weiter
  }

  useEffect(() => {
    if (!active || blocked) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && clear()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, blocked, clear])

  return { active, ids, chosen, possible: own.length > 0, pick, start: () => setStarted(true), full, all, clear }
}

/** Leiste oben, solange eine Auswahl läuft. `onRemove` (nur Admin, nur im Album) nimmt die Bilder aus dem Album. */
export function SelectionBar({ selection, onRemove }: { selection: Selection; onRemove?: (photos: Photo[]) => void }) {
  const { t } = useLang()
  const download = useDownloads()
  const { active, chosen, full, all, clear } = selection
  if (!active) return null
  const n = chosen.length
  return (
    <div className="tl-bar" role="toolbar" aria-label={t.tlSelected(n)}>
      <button aria-label={t.tlClear} title={t.tlClear} onClick={clear}>
        <IconClose />
      </button>
      <span role="status">{t.tlSelected(n)}</span>
      <button className="wide" onClick={all}>
        {full ? t.selectNone : t.selectAll}
      </button>
      <button
        aria-label={t.download}
        title={t.download}
        disabled={n === 0}
        onClick={() => {
          download(chosen.map((p) => ({ id: p.id, video: !!p.video })))
          clear()
        }}
      >
        <IconDownload size={22} />
      </button>
      {onRemove && (
        <button
          aria-label={t.removeFromAlbum}
          title={t.removeFromAlbum}
          disabled={n === 0}
          onClick={() => {
            onRemove(chosen)
            clear()
          }}
        >
          <IconOut />
        </button>
      )}
    </div>
  )
}
