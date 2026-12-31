'use client'

import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { IconClose } from './ui'

const PARALLEL = 2
const EMPTY = { total: 0, done: 0, failed: [], videos: false }

export interface Download {
  id: string
  video: boolean
}

const Queue = createContext<(files: Download[]) => void>(() => {})
/** Stellt Bilder in die Warteschlange. */
export const useDownloads = () => useContext(Queue)

function click(href: string, name: string) {
  const a = document.createElement('a')
  a.href = href
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Holt ein Bild und übergibt es dem Browser als eigene Datei. */
async function save({ id, video }: Download, signal: AbortSignal) {
  if (video) return saveVideo(id, signal)
  const res = await fetch(`/api/download/${id}`, { signal, cache: 'no-store' })
  if (!res.ok) throw new Error(String(res.status))
  const url = URL.createObjectURL(await res.blob())
  if (signal.aborted) return URL.revokeObjectURL(url)
  click(url, res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] || `${id}.jpg`)
  // Der Browser liest die Datei noch, wenn click() schon zurück ist
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  // Zu viele Dateien auf einen Schlag lässt mancher Browser fallen
  await pause(200)
}

let turn: Promise<unknown> = Promise.resolve()
/**
 * Videos lädt der Browser selbst, mit eigener Anzeige: Ganz im Speicher der Seite wären sie
 * fürs Handy zu gross. Hier zählt, dass der Download begonnen hat; eines nach dem anderen.
 */
function saveVideo(id: string, signal: AbortSignal): Promise<void> {
  const mine = turn.then(async () => {
    if (signal.aborted) return
    const res = await fetch(`/api/download/${id}?check`, { signal, cache: 'no-store' })
    if (!res.ok) throw new Error(String(res.status))
    click(`/api/download/${id}`, '')
    await pause(1500)
  })
  turn = mine.catch(() => {})
  return mine
}

/**
 * Warteschlange für Downloads: jede Datei einzeln, zwei gleichzeitig. Sie sitzt über
 * allen Seiten und läuft weiter, wenn man auf der Website weiterblättert.
 */
export function DownloadProvider({ children }: { children: ReactNode }) {
  const { t } = useLang()
  const waiting = useRef<Download[]>([])
  const running = useRef(0)
  const stop = useRef(new AbortController())
  const [state, setState] = useState<{ total: number; done: number; failed: Download[]; videos: boolean }>(EMPTY)
  const busy = state.total > state.done + state.failed.length

  const work = useCallback(async () => {
    running.current++
    const { signal } = stop.current
    for (let next = waiting.current.shift(); next; next = waiting.current.shift()) {
      const current = next
      try {
        await save(current, signal)
        if (signal.aborted) break
        setState((s) => ({ ...s, done: s.done + 1 }))
      } catch {
        if (signal.aborted) break
        setState((s) => ({ ...s, failed: [...s.failed, current] }))
      }
    }
    if (!signal.aborted) running.current--
  }, [])

  const add = useCallback(
    (files: Download[]) => {
      const videos = files.some((f) => f.video)
      if (running.current === 0) setState({ total: files.length, done: 0, failed: [], videos })
      else setState((s) => ({ ...s, total: s.total + files.length, videos: s.videos || videos }))
      waiting.current.push(...files)
      while (running.current < Math.min(PARALLEL, waiting.current.length + running.current)) work()
    },
    [work]
  )
  const cancel = () => {
    stop.current.abort()
    stop.current = new AbortController()
    waiting.current = []
    running.current = 0
    setState(EMPTY)
  }

  // Fertig ohne Fehler: die Anzeige verschwindet von selbst
  useEffect(() => {
    if (busy || !state.total || state.failed.length) return
    const timer = setTimeout(() => setState(EMPTY), state.videos ? 9000 : 5000)
    return () => clearTimeout(timer)
  }, [busy, state])
  // Fenster schliessen bricht ab: vorher fragen
  useEffect(() => {
    if (!busy) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [busy])

  return (
    <Queue.Provider value={add}>
      {children}
      {state.total > 0 && (
        <div className="glass glass-dk dl-queue">
          <div role="status">{busy ? t.dlRunning(state.done, state.total) : state.failed.length ? t.dlFailed(state.done, state.failed.length) : `${t.dlDone(state.done)}${state.videos ? `. ${t.dlVideos}` : ''}`}</div>
          {!busy && state.failed.length > 0 && (
            <button className="retry" onClick={() => add(state.failed)}>
              {t.dlRetry}
            </button>
          )}
          <button aria-label={busy ? t.dlCancel : t.close} title={busy ? t.dlCancel : t.close} onClick={cancel}>
            <IconClose size={16} />
          </button>
          <progress max={state.total} value={state.done + state.failed.length} />
        </div>
      )}
    </Queue.Provider>
  )
}
