'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { imgUrl, retryImage } from '@/lib/photo'
import type { T } from '@/lib/i18n'
import type { Choice, Contribution } from '@/lib/contributions'
import type { PendingVideo } from '@/lib/videoUploads'
import { sendVideo } from '@/lib/sendVideo'
import { IconCheck, IconClose } from './ui'

interface Info {
  name: string | null
  allowed: boolean
  maxBytes: number
  choices: Choice[]
  maxVideoBytes: number
  mine: Contribution[]
  /** Videos, die noch nicht im Album liegen */
  uploads: PendingVideo[]
}

interface Item {
  key: number
  file: File
  video: boolean
  url: string
  /** Eigene Wahl für dieses Bild; null = wie für alle */
  groups: number[] | null
  state: 'ready' | 'sending' | 'done' | 'failed'
  progress: number
  /** Die Verbindung ist weg, es wird wieder versucht */
  waiting?: boolean
  error?: string
}

const PARALLEL = 2
const isVideoFile = (f: File) => f.type.startsWith('video/') || /\.(mp4|mov|m4v)$/i.test(f.name)
const keyOf = (groups: number[]) => [...groups].sort((a, b) => a - b).join(',') || 'me'
const fromKey = (key: string) => (key === 'me' ? [] : key.split(',').map(Number))

const ownIds = (choices: Choice[]) => choices.filter((c) => c.own).map((c) => c.id)

/** Sichtbarkeiten fürs Auswahlmenü an einem einzelnen Bild: die eigenen Gruppen, allein oder mit einer weiteren. */
function options(choices: Choice[], current: number[] | null, t: T): { key: string; label: string }[] {
  const own = ownIds(choices)
  const label = (ids: number[]) =>
    ids
      .map((id) => choices.find((c) => c.id === id))
      .map((c) => (c ? (c.is_public ? t.visPublic : c.name) : t.visOther))
      .join(' + ')
  const list = [own, ...choices.filter((c) => !c.own).map((c) => [...own, c.id])].map((ids) => ({ key: keyOf(ids), label: label(ids) }))
  // «Nur ich» gibt es nur noch an älteren Beiträgen
  if (current && !list.some((o) => o.key === keyOf(current))) list.push({ key: keyOf(current), label: current.length ? label(current) : t.visMe })
  return list
}

/** Dialog im Album: Fotos und Videos hochladen, mit Wahl der Sichtbarkeit, und die eigenen verwalten. */
export function Contribute({ albumId, onClose, onChanged }: { albumId: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useLang()
  const [info, setInfo] = useState<Info | null>(null)
  const [tab, setTab] = useState<'add' | 'mine'>('add')
  const [error, setError] = useState<string | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [name, setName] = useState('')
  const [extra, setExtra] = useState<number[]>([]) // zusätzlich zu den eigenen Gruppen
  const [busy, setBusy] = useState(false)
  const next = useRef(1)
  const box = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const r = await fetch(`/api/albums/${albumId}/contributions`, { cache: 'no-store' }).catch(() => null)
    if (!r?.ok) {
      setError(t.errorGeneric)
      return null
    }
    const data = (await r.json()) as Info
    setInfo(data)
    return data
  }, [albumId, t])

  useEffect(() => {
    load().then((d) => {
      if (!d) return
      setName((n) => n || d.name || '')
      if (!d.allowed) setTab('mine')
    })
    // Nur beim Öffnen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Fertig hochgeladene Videos gehen auf dem Server noch an Immich; nachsehen, bis sie im Album liegen
  const queued = info?.uploads.filter((u) => u.state === 'queued').length || 0
  const before = useRef(0)
  useEffect(() => {
    if (queued < before.current) onChanged()
    before.current = queued
    if (!queued) return
    const timer = setInterval(load, 4000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, load])

  // Vorschauen im Browser freigeben, wenn der Dialog zugeht
  const urls = useRef<string[]>([])
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), [])

  useEffect(() => {
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    box.current?.focus()
    return () => {
      document.body.style.overflow = before
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    const onLeave = (e: BeforeUnloadEvent) => busy && e.preventDefault()
    window.addEventListener('keydown', onKey)
    window.addEventListener('beforeunload', onLeave)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('beforeunload', onLeave)
    }
  }, [busy, onClose])

  const change = (key: number, part: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...part } : i)))

  const add = (files: FileList | null) => {
    if (!files || !info) return
    const fresh = Array.from(files).map((file): Item => {
      const url = URL.createObjectURL(file)
      urls.current.push(url)
      const video = isVideoFile(file)
      const tooBig = file.size > (video ? info.maxVideoBytes : info.maxBytes)
      return { key: next.current++, file, video, url, groups: null, progress: 0, state: tooBig ? 'failed' : 'ready', error: tooBig ? 'too_big' : undefined }
    })
    // Zweimal dieselbe Datei gewählt: einmal genügt
    const id = (i: Item) => `${i.file.name}|${i.file.size}|${i.file.lastModified}`
    setItems((list) => {
      const have = new Set(list.map(id))
      return [...list, ...fresh.filter((i) => !have.has(id(i)))]
    })
  }

  const send = (item: Item, visible: number[]) =>
    new Promise<string | null>((resolve) => {
      const q = new URLSearchParams({ groups: visible.join(','), name: item.file.name, date: String(item.file.lastModified) })
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `/api/albums/${albumId}/contributions?${q}`)
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.upload.onprogress = (e) => e.lengthComputable && change(item.key, { progress: e.loaded / e.total })
      xhr.onload = () => {
        if (xhr.status === 200) return resolve(null)
        let code = ''
        try {
          code = JSON.parse(xhr.responseText).error
        } catch {}
        resolve(code || (xhr.status === 413 ? 'too_big' : 'failed'))
      }
      xhr.onerror = () => resolve('offline')
      xhr.send(item.file)
    })

  const start = async () => {
    if (!info) return
    const groups = [...ownIds(info.choices), ...extra]
    setError(null)
    setBusy(true)
    try {
      const r = await fetch('/api/account', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
      if (!r.ok) throw new Error()
    } catch {
      setError(t.errorGeneric)
      setBusy(false)
      return
    }
    // Ein Handy, das einschläft, bricht den Upload ab
    const awake = await navigator.wakeLock?.request('screen').catch(() => null)
    const queue = items.filter((i) => i.state === 'ready' || (i.state === 'failed' && i.error !== 'too_big' && i.error !== 'type'))
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        change(item.key, { state: 'sending', progress: 0, error: undefined })
        const { key } = item
        const visible = item.groups ?? groups
        const problem = item.video ? await sendVideo(albumId, item.file, visible, (part) => change(key, part)) : await send(item, visible)
        change(key, problem ? { state: 'failed', waiting: false, error: problem } : { state: 'done', progress: 1 })
      }
    }
    await Promise.all(Array.from({ length: PARALLEL }, worker))
    void awake?.release().catch(() => {})
    setBusy(false)
    onChanged()
    load()
  }

  const setMine = async (id: string, value: number[]) => {
    const r = await fetch(`/api/contributions/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ groups: value }) }).catch(() => null)
    setError(r?.ok ? null : t.errorGeneric)
    await load()
    onChanged()
  }
  const removeMine = async (id: string, pending = false) => {
    if (!confirm(t.upDeleteConfirm)) return
    const r = await fetch(`/api/${pending ? 'video-uploads' : 'contributions'}/${id}`, { method: 'DELETE' }).catch(() => null)
    setError(r?.ok ? null : t.errorGeneric)
    await load()
    onChanged()
  }

  const toggle = (id: number) => setExtra((cur) => (cur.includes(id) ? cur.filter((g) => g !== id) : [...cur, id]))

  const done = items.filter((i) => i.state === 'done').length
  const failed = items.filter((i) => i.state === 'failed').length
  const doneVideos = items.filter((i) => i.state === 'done' && i.video).length
  const ready = items.filter((i) => i.state === 'ready')
  const open = ready.length
  const mineCount = info ? info.mine.length + info.uploads.length : 0
  const retry = items.some((i) => i.state === 'failed' && i.error !== 'too_big' && i.error !== 'type')
  const isPublic = !!info?.choices.some((c) => c.is_public && extra.includes(c.id))
  const problem = (code?: string) =>
    ({ too_big: t.upTooBig, type: t.upWrongType, taken: t.upTaken, too_many: t.upTooMany, offline: t.upOffline, unauthorized: t.notSignedIn })[code || ''] || t.upFailed
  const missing = !name.trim() ? t.upNeedName : null
  const all = useMemo(() => (info ? options(info.choices, null, t) : []), [info, t])

  return (
    <div className="overlay" onClick={() => !busy && items.length === 0 && onClose()}>
      <div ref={box} tabIndex={-1} className="dialog contribute" role="dialog" aria-modal="true" aria-labelledby="up-title" onClick={(e) => e.stopPropagation()}>
        <div className="up-head">
          <h2 id="up-title" className="display">
            {tab === 'add' ? t.upDialog : t.upMine}
          </h2>
          <button className="pill icon" aria-label={t.close} disabled={busy} onClick={onClose}>
            <IconClose size={18} />
          </button>
        </div>

        {info && info.allowed && mineCount > 0 && (
          <span className="seg" role="group" style={{ display: 'flex', width: 'fit-content', marginBottom: 16 }}>
            <button aria-pressed={tab === 'add'} disabled={busy} onClick={() => setTab('add')}>
              {t.upTitle}
            </button>
            <button aria-pressed={tab === 'mine'} disabled={busy} onClick={() => setTab('mine')}>
              {t.upMine} ({mineCount})
            </button>
          </span>
        )}
        {error && (
          <p role="alert" className="up-error">
            {error}
          </p>
        )}
        {!info ? (
          !error && <p>{t.loading}</p>
        ) : tab === 'mine' ? (
          mineCount === 0 ? (
            <p>{t.upNoneYet}</p>
          ) : (
            <div className="up-grid">
              {info.uploads.map((u) => (
                <div key={u.id} className="up-tile">
                  <span className="up-name">{u.name}</span>
                  <span className={`up-state ${u.state === 'queued' ? '' : 'bad'}`}>{u.state === 'queued' ? t.upQueued : u.state === 'failed' ? problem(u.error || '') : t.upHalf}</span>
                  <button className="up-delete" onClick={() => removeMine(u.id, true)}>
                    {t.upDelete}
                  </button>
                </div>
              ))}
              {info.mine.map((m) => (
                <div key={m.id} className="up-tile">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={imgUrl(m.id)} alt="" loading="lazy" onError={retryImage} />
                  {m.video && <span className="up-state">▶ Video{m.video.ready ? '' : ` · ${t.upPreparing}`}</span>}
                  <select aria-label={t.upWho} value={m.custom ? keyOf(m.groups) : 'album'} onChange={(e) => setMine(m.id, fromKey(e.target.value))}>
                    {!m.custom && <option value="album">{t.visAlbum}</option>}
                    {options(info.choices, m.custom ? m.groups : null, t).map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <button className="up-delete" onClick={() => removeMine(m.id)}>
                    {t.upDelete}
                  </button>
                </div>
              ))}
            </div>
          )
        ) : (
          <>
            <label className={`pill ${items.length ? '' : 'pill-solid'} up-pick`} aria-disabled={busy}>
              {items.length ? t.upMore : t.upPick}
              <input
                type="file"
                multiple
                disabled={busy}
                accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif,video/mp4,video/quicktime,.mp4,.mov"
                onChange={(e) => {
                  add(e.target.files)
                  e.target.value = ''
                }}
              />
            </label>
            {items.length === 0 && <p className="up-note">{t.upFormats}</p>}

            {items.length > 0 && (
              <>
                <fieldset disabled={busy}>
                  <legend>{t.upWho}</legend>
                  <div className="up-choices">
                    {info.choices
                      .filter((c) => c.own)
                      .map((c) => (
                        <span key={c.id} className="pill own">
                          <IconCheck /> {c.name}
                        </span>
                      ))}
                  </div>
                  <p className="up-note">{t.upWhoOwn}</p>
                  <p className="up-also" id="up-also">
                    {t.upWhoAlso}
                  </p>
                  <div className="up-choices" role="group" aria-labelledby="up-also">
                    {info.choices
                      .filter((c) => !c.own)
                      .map((c) => (
                        <button key={c.id} type="button" className="pill" aria-pressed={extra.includes(c.id)} onClick={() => toggle(c.id)}>
                          {c.is_public ? t.visPublic : c.name}
                        </button>
                      ))}
                  </div>
                  <p className="up-note" role="status">
                    {isPublic ? t.upWhoPublic : t.upWhoGroups}
                  </p>
                </fieldset>

                <label className="up-label" htmlFor="up-name">
                  {t.upName}
                </label>
                <input id="up-name" className="field" maxLength={80} autoComplete="name" disabled={busy} value={name} onChange={(e) => setName(e.target.value)} />
                <p className="up-note">{t.upNameNote}</p>

                <div className="up-grid">
                  {items.map((i) => (
                    <div key={i.key} className={`up-tile ${i.state}`}>
                      <Preview item={i} />
                      {i.state === 'sending' && <progress max={1} value={i.progress} aria-label={i.file.name} />}
                      {i.state === 'done' ? (
                        <span className="up-state">✓ {i.video ? t.upSent : t.upDone}</span>
                      ) : i.state === 'failed' ? (
                        <span className="up-state bad">{problem(i.error)}</span>
                      ) : i.state === 'sending' ? (
                        <span className="up-state">{i.waiting ? t.upWaiting : i.progress < 1 ? `${Math.round(i.progress * 100)} %` : t.upSaving}</span>
                      ) : (
                        <select aria-label={`${t.upWho} ${i.file.name}`} disabled={busy} value={i.groups ? keyOf(i.groups) : ''} onChange={(e) => change(i.key, { groups: e.target.value ? fromKey(e.target.value) : null })}>
                          <option value="">{t.upSame}</option>
                          {all.map((o) => (
                            <option key={o.key} value={o.key}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                      {!busy && i.state !== 'done' && (
                        <button className="up-x" aria-label={`${t.upSkip}: ${i.file.name}`} onClick={() => setItems((l) => l.filter((x) => x.key !== i.key))}>
                          <IconClose size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="up-foot">
                  {busy ? (
                    <span role="status">{t.upProgress(done + failed, items.length)}</span>
                  ) : (
                    <>
                      {(open > 0 || retry) && (
                        <button className="pill pill-solid" disabled={!!missing} onClick={start}>
                          {open > 0 ? t.upStart(t.photos(open, ready.filter((i) => i.video).length)) : t.upRetry}
                        </button>
                      )}
                      {open === 0 && done > 0 && (
                        <button className="pill pill-light" onClick={onClose}>
                          {t.upToAlbum}
                        </button>
                      )}
                      <span role="status">{open > 0 && missing ? missing : [done > doneVideos ? t.upResult(done - doneVideos) : '', doneVideos ? t.upVideosSent(doneVideos) : ''].filter(Boolean).join(' ')}</span>
                    </>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** Vorschau aus der gewählten Datei. Viele Browser können HEIC nicht anzeigen, dann steht der Name da. */
function Preview({ item }: { item: Item }) {
  const [broken, setBroken] = useState(false)
  if (broken) return <span className="up-name">{item.file.name}</span>
  // Ohne «#t» zeigt Safari statt eines Standbilds nur Schwarz
  if (item.video) return <video src={`${item.url}#t=0.1`} aria-label={item.file.name} preload="metadata" muted playsInline onError={() => setBroken(true)} />
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={item.url} alt={item.file.name} loading="lazy" decoding="async" onError={() => setBroken(true)} />
}
