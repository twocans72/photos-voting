'use client'

import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { IconClose } from './ui'

const PARALLEL = 2

const Queue = createContext<(ids: string[]) => void>(() => {})
/** Stellt Bilder in die Warteschlange. */
export const useDownloads = () => useContext(Queue)

/** Holt ein Bild und übergibt es dem Browser als eigene Datei. */
async function save(id: string, signal: AbortSignal) {
  const res = await fetch(`/api/download/${id}`, { signal, cache: 'no-store' })
  if (!res.ok) throw new Error(String(res.status))
  const url = URL.createObjectURL(await res.blob())
  if (signal.aborted) return URL.revokeObjectURL(url)
  const a = document.createElement('a')
  a.href = url
  a.download = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] || `${id}.jpg`
  document.body.append(a)
  a.click()
  a.remove()
  // Der Browser liest die Datei noch, wenn click() schon zurück ist
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  // Zu viele Dateien auf einen Schlag lässt mancher Browser fallen
  await new Promise((done) => setTimeout(done, 200))
}

/**
 * Warteschlange für Downloads: jedes Bild einzeln, zwei gleichzeitig. Sie sitzt über
 * allen Seiten und läuft weiter, wenn man auf der Website weiterblättert.
 */
export function DownloadProvider({ children }: { children: ReactNode }) {
  const { t } = useLang()
  const waiting = useRef<string[]>([])
  const running = useRef(0)
  const stop = useRef(new AbortController())
  const [state, setState] = useState<{ total: number; done: number; failed: string[] }>({ total: 0, done: 0, failed: [] })
  const busy = state.total > state.done + state.failed.length

  const work = useCallback(async () => {
    running.current++
    const { signal } = stop.current
    for (let id = waiting.current.shift(); id; id = waiting.current.shift()) {
      const current = id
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
    (ids: string[]) => {
      if (running.current === 0) setState({ total: ids.length, done: 0, failed: [] })
      else setState((s) => ({ ...s, total: s.total + ids.length }))
      waiting.current.push(...ids)
      while (running.current < Math.min(PARALLEL, waiting.current.length + running.current)) work()
    },
    [work]
  )
  const cancel = () => {
    stop.current.abort()
    stop.current = new AbortController()
    waiting.current = []
    running.current = 0
    setState({ total: 0, done: 0, failed: [] })
  }

  // Fertig ohne Fehler: die Anzeige verschwindet von selbst
  useEffect(() => {
    if (busy || !state.total || state.failed.length) return
    const timer = setTimeout(() => setState({ total: 0, done: 0, failed: [] }), 5000)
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
          <div role="status">{busy ? t.dlRunning(state.done, state.total) : state.failed.length ? t.dlFailed(state.done, state.failed.length) : t.dlDone(state.done)}</div>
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
