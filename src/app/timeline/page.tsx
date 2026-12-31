'use client'

import { memo, MouseEvent, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useLang } from '@/lib/LanguageContext'
import { useSession } from '@/lib/SessionContext'
import { pick } from '@/lib/albumText'
import { countryName } from '@/lib/countries'
import { exifLine, imgUrl, Photo } from '@/lib/photo'
import type { TimelineItem } from '@/lib/immich'
import { useDownloads } from '@/components/Downloads'
import { IconAlbum, IconCheck, IconClose, IconDownload, IconNext, IconPrev, IconTrash, SiteFooter, SiteHeader } from '@/components/ui'

/** `albums`: Alben der Website, in denen es liegt */
type Item = TimelineItem & { albums: number[] }
interface Month {
  month: string
  count: number
}
interface Info {
  date: string
  place: string | null
  country: string | null
  exif: Photo['exif']
  albums: { id: number; title: string; title_en: string | null }[]
}

interface AdminAlbum {
  id: number
  title: string
  title_de: string | null
  title_en: string | null
  cover_asset_id: string | null
  is_visible: number
  gone_at: number | null
  groups: string[]
}

const HOLD = 450 // ms, bis langes Drücken am Handy auswählt
const change = (body: { action: 'trash' | 'restore' | 'album' | 'unalbum'; ids: string[]; albumId?: number }) =>
  fetch('/api/admin/timeline', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => {
    const d = await r.json().catch(() => ({}))
    return r.ok ? d : Promise.reject(d.error)
  })

const get = <T,>(url: string): Promise<T> => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))

/** Alle Fotos und Videos aus Immich nach Aufnahmedatum, auch ohne Album. Nur für den Admin. */
export default function TimelinePage() {
  const { t, lang } = useLang()
  const { admin, ready } = useSession()
  const download = useDownloads()
  const open = !!admin && admin.viewAs === null
  const [months, setMonths] = useState<Month[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState<Record<string, Item[]>>({})
  const [broken, setBroken] = useState<Set<string>>(new Set())
  const [year, setYear] = useState('')
  const [focus, setFocus] = useState<{ month: number; index: number } | null>(null)
  const [selected, setSelected] = useState<Map<string, Item>>(new Map())
  const [ask, setAsk] = useState<{ what: 'trash' | 'album'; items: Item[] } | null>(null)
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null)
  const anchor = useRef<string | null>(null) // zuletzt angeklickt, Anfang eines Bereichs
  const jumped = useRef<string | null>(null) // Monat, der nach einem Sprung oben bleiben soll
  const pending = useRef(new Map<string, Promise<Item[]>>())
  const list = useRef<HTMLDivElement>(null)

  const readMonths = useCallback(() => {
    setFailed(false)
    get<Month[]>('/api/admin/timeline').then(setMonths, () => setFailed(true))
  }, [])
  useEffect(() => {
    if (open) readMonths()
  }, [open, readMonths])

  /** Liest einen Monat höchstens einmal; nach einem Fehler ist ein neuer Versuch möglich. */
  const load = useCallback((month: string): Promise<Item[]> => {
    const running = pending.current.get(month)
    if (running) return running
    const p = get<Item[]>(`/api/admin/timeline?month=${month}`)
    pending.current.set(month, p)
    setBroken((b) => (b.has(month) ? new Set(Array.from(b).filter((m) => m !== month)) : b))
    p.then(
      (items) => setLoaded((l) => ({ ...l, [month]: items })),
      () => {
        pending.current.delete(month)
        setBroken((b) => new Set(b).add(month))
      }
    )
    return p
  }, [])

  // Monate laden, sobald sie in die Nähe kommen; kurz warten, damit ein Sprung über Jahre nicht alles dazwischen lädt
  useEffect(() => {
    if (!months || !list.current) return
    const timers = new Map<Element, ReturnType<typeof setTimeout>>()
    const watch = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          clearTimeout(timers.get(e.target))
          if (!e.isIntersecting) continue
          timers.set(
            e.target,
            setTimeout(() => {
              watch.unobserve(e.target)
              load((e.target as HTMLElement).dataset.month!).catch(() => {})
            }, 120)
          )
        }
      },
      { rootMargin: '400px 0px 1200px' }
    )
    list.current.querySelectorAll('[data-month]').forEach((el) => watch.observe(el))
    return () => {
      watch.disconnect()
      timers.forEach((x) => clearTimeout(x))
    }
  }, [months, load])

  // Welches Jahr steht gerade oben?
  useEffect(() => {
    if (!months || !list.current) return
    const sections = Array.from(list.current.querySelectorAll<HTMLElement>('[data-month]'))
    let frame = 0
    const read = () => {
      frame = 0
      const current = sections.find((s) => s.getBoundingClientRect().bottom > 100)
      if (current) setYear(current.dataset.month!.slice(0, 4))
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read)
    }
    read()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [months])

  // Nach einem Sprung ändern nachgeladene Monate darüber die Höhe: das Ziel oben halten, bis jemand scrollt
  useLayoutEffect(() => {
    if (jumped.current) list.current?.querySelector(`[data-month="${jumped.current}"]`)?.scrollIntoView()
  }, [loaded])
  useEffect(() => {
    const free = () => {
      jumped.current = null
    }
    const kinds = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
    kinds.forEach((k) => window.addEventListener(k, free, { passive: true }))
    return () => kinds.forEach((k) => window.removeEventListener(k, free))
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.undo ? 10000 : 4000)
    return () => clearTimeout(timer)
  }, [toast])

  // ── Auswahl ──
  const failure = (error: unknown) => setToast({ text: error === 'no_key' ? t.tlNoKey : error === 'key_rights' ? t.tlKeyRights : t.timelineFailed })
  /** Alle auswählen; sind es schon alle, alle abwählen. */
  const toggle = useCallback((items: Item[]) => {
    setSelected((old) => {
      const next = new Map(old)
      if (items.every((p) => old.has(p.id))) items.forEach((p) => next.delete(p.id))
      else items.forEach((p) => next.set(p.id, p))
      return next
    })
  }, [])
  const clear = useCallback(() => {
    setSelected(new Map())
    anchor.current = null
  }, [])

  /** Wählt vom letzten angeklickten Bild bis hierher aus, auch über Monate, die noch nicht geladen sind. */
  const selectRange = async (month: number, id: string) => {
    const at = months!.findIndex((m) => loaded[m.month]?.some((p) => p.id === anchor.current))
    if (at < 0) return
    const [a, b] = at < month ? [at, month] : [month, at]
    try {
      const flat = (await Promise.all(months!.slice(a, b + 1).map((m) => load(m.month).then((l) => loaded[m.month] || l)))).flat()
      const i = flat.findIndex((p) => p.id === anchor.current)
      const k = flat.findIndex((p) => p.id === id)
      if (i < 0 || k < 0) return
      setSelected((old) => {
        const next = new Map(old)
        flat.slice(Math.min(i, k), Math.max(i, k) + 1).forEach((p) => next.set(p.id, p))
        return next
      })
      anchor.current = id
    } catch {
      setToast({ text: t.timelineFailed })
    }
  }
  const pickTile = (month: number, item: Item, shift: boolean) => {
    if (shift && anchor.current) return void selectRange(month, item.id)
    anchor.current = item.id
    toggle([item])
  }
  // Fester Rückruf für die Kacheln, damit bei einer Auswahl nicht tausend davon neu gezeichnet werden
  const tileAction = (kind: 'open' | 'pick' | 'day', month: number, item: Item, shift: boolean) => {
    const items = loaded[months![month].month]
    if (kind === 'day') return toggle(items.filter((p) => p.day === item.day))
    if (kind === 'pick' || selected.size > 0) return pickTile(month, item, shift)
    setFocus({ month, index: items.findIndex((p) => p.id === item.id) })
  }
  const latest = useRef(tileAction)
  useEffect(() => {
    latest.current = tileAction
  })
  const onTile = useCallback((...args: Parameters<typeof tileAction>) => latest.current(...args), []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selected.size || ask) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && clear()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected.size, ask, clear])

  // ── Papierkorb ──
  const trash = async (items: Item[]) => {
    const ids = items.map((p) => p.id)
    const gone = new Set(ids)
    await change({ action: 'trash', ids })
    setAsk(null)
    clear()
    setLoaded((l) => Object.fromEntries(Object.entries(l).map(([m, list]) => [m, list.some((p) => gone.has(p.id)) ? list.filter((p) => !gone.has(p.id)) : list])))
    const undo = () =>
      change({ action: 'restore', ids }).then(() => {
        // Neu lesen statt einsortieren: Immich kennt die Reihenfolge
        for (const m of new Set(items.map((p) => months!.find((x) => loaded[x.month]?.some((q) => q.id === p.id))?.month))) {
          if (!m) continue
          pending.current.delete(m)
          load(m).catch(() => {})
        }
        setToast({ text: t.tlRestored })
      }, failure)
    setToast({ text: t.tlTrashed(ids.length), undo })
  }
  /** Hält nach, in welchen Alben die Bilder liegen. */
  const mark = (items: Item[], next: (albums: number[]) => number[]) => {
    const ids = new Set(items.map((p) => p.id))
    setLoaded((l) => Object.fromEntries(Object.entries(l).map(([m, list]) => [m, list.some((p) => ids.has(p.id)) ? list.map((p) => (ids.has(p.id) ? { ...p, albums: next(p.albums) } : p)) : list])))
  }
  const removeFrom = async (album: AdminAlbum, items: Item[]) => {
    const inside = items.filter((p) => p.albums.includes(album.id))
    const r: { removed: number } = await change({ action: 'unalbum', ids: inside.map((p) => p.id), albumId: album.id })
    mark(inside, (ids) => ids.filter((id) => id !== album.id))
    setAsk(null)
    clear()
    setToast({ text: t.tlRemoved(r.removed, pick(lang, album.title_de || album.title, album.title_en)), undo: () => addTo(album, inside).catch(failure) })
  }
  const addTo = async (album: AdminAlbum, items: Item[]) => {
    const r: { added: number; already: number } = await change({ action: 'album', ids: items.map((p) => p.id), albumId: album.id })
    mark(items, (ids) => (ids.includes(album.id) ? ids : [...ids, album.id]))
    setAsk(null)
    clear()
    setToast({ text: t.tlAdded(r.added, pick(lang, album.title_de || album.title, album.title_en)) + (r.already ? `, ${t.tlAlready(r.already)}` : '') })
  }

  /** Auswahl herunterladen, in der Reihenfolge der Timeline. */
  const save = () => {
    const photos = Array.from(selected.values()).filter((p) => !p.video).sort((a, b) => b.day.localeCompare(a.day))
    if (photos.length < selected.size) setToast({ text: t.dlNoVideo })
    if (!photos.length) return
    download(photos.map((p) => p.id))
    clear()
  }

  const years = useMemo(() => Array.from(new Set((months || []).map((m) => m.month.slice(0, 4)))), [months])
  const countOf = (m: Month) => loaded[m.month]?.length ?? m.count
  const total = (months || []).reduce((n, m) => n + countOf(m), 0)
  const locale = lang === 'de' ? 'de-CH' : 'en-GB'
  const format = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { ...o, timeZone: 'UTC' })

  const dayName = (day: string) => format(day, { weekday: 'short', day: 'numeric', month: 'short' })

  const jump = (y: string) => {
    const el = list.current?.querySelector<HTMLElement>(`[data-month^="${y}"]`)
    if (!el) return
    jumped.current = el.dataset.month!
    el.scrollIntoView()
  }

  /** Blättert über die Monatsgrenze hinaus und lädt den nächsten Monat, wenn er noch fehlt. */
  const go = async (d: 1 | -1) => {
    if (!focus || !months) return
    const inside = focus.index + d
    if (inside >= 0 && inside < (loaded[months[focus.month].month]?.length || 0)) return setFocus({ ...focus, index: inside })
    const month = focus.month + d
    if (!months[month]) return
    const items = await load(months[month].month).catch(() => [])
    // Nur weiter, wenn inzwischen niemand geschlossen oder geblättert hat
    if (items.length) setFocus((f) => (f === focus ? { month, index: d > 0 ? 0 : items.length - 1 } : f))
  }

  // Im grossen Bild gelöscht: das nächste rückt nach, am Monatsende das letzte des Monats
  const left = focus && months ? loaded[months[focus.month].month]?.length ?? 0 : 0
  useEffect(() => {
    if (focus && focus.index >= left) setFocus(left ? { ...focus, index: left - 1 } : null)
  }, [focus, left])

  const current = focus && months ? loaded[months[focus.month].month]?.[focus.index] : undefined

  return (
    <>
      <SiteHeader title={t.timeline} />
      <main>
        <div className="album-hero">
          <h1 className="display">{t.timeline}</h1>
          {months && <div className="meta">{t.timelineTotal(total)}</div>}
        </div>
        {!ready || (open && !months && !failed) ? (
          <p style={{ margin: '0 20px' }}>{t.loading}</p>
        ) : !open ? (
          <div style={{ margin: '0 20px' }}>
            <p>{admin ? t.timelineViewAs : t.timelineOnlyAdmin}</p>
            {!admin && (
              <p style={{ marginTop: 18 }}>
                <Link className="pill" href="/admin/login">
                  {t.timelineAdminLogin}
                </Link>
              </p>
            )}
          </div>
        ) : failed ? (
          <Retry onClick={readMonths} />
        ) : (
          <>
            <div className={`tl${selected.size ? ' selecting' : ''}`} ref={list}>
              {months!.map((m, i) => (
                <section key={m.month} className="tl-month" data-month={m.month}>
                  <h2 className="display">
                    {!!loaded[m.month]?.length && (
                      <button className="tl-check" aria-pressed={loaded[m.month].every((p) => selected.has(p.id))} aria-label={t.tlSelectDay(format(m.month, { month: 'long', year: 'numeric' }))} onClick={() => toggle(loaded[m.month])}>
                        <IconCheck />
                      </button>
                    )}
                    {format(m.month, { month: 'long', year: 'numeric' })}
                    <span>{countOf(m)}</span>
                  </h2>
                  {loaded[m.month] ? (
                    <div className="tl-row">
                      {loaded[m.month].map((p, k, all) => (
                        <Tile key={p.id} item={p} month={i} on={selected.has(p.id)} first={k === 0 || all[k - 1].day !== p.day} day={dayName(p.day)} act={onTile} />
                      ))}
                    </div>
                  ) : broken.has(m.month) ? (
                    <Retry onClick={() => load(m.month).catch(() => {})} />
                  ) : (
                    <Placeholder count={m.count} />
                  )}
                </section>
              ))}
            </div>
            <nav className="tl-years" aria-label={t.timelineYears}>
              {years.map((y) => (
                <button key={y} aria-current={y === year || undefined} onClick={() => jump(y)}>
                  {y}
                </button>
              ))}
            </nav>
          </>
        )}
      </main>
      {selected.size > 0 && (
        <div className="tl-bar" role="toolbar" aria-label={t.tlSelected(selected.size)}>
          <button aria-label={t.tlClear} title={t.tlClear} onClick={clear}>
            <IconClose />
          </button>
          <span role="status">{t.tlSelected(selected.size)}</span>
          <button aria-label={t.download} title={t.download} onClick={save}>
            <IconDownload size={22} />
          </button>
          <button aria-label={t.tlAdd} title={t.tlAdd} onClick={() => setAsk({ what: 'album', items: Array.from(selected.values()) })}>
            <IconAlbum />
          </button>
          <button aria-label={t.tlTrash} title={t.tlTrash} onClick={() => setAsk({ what: 'trash', items: Array.from(selected.values()) })}>
            <IconTrash />
          </button>
        </div>
      )}
      {current && <Large item={current} go={go} onClose={() => setFocus(null)} onAsk={(what) => setAsk({ what, items: [current] })} quiet={!!ask} />}
      {ask?.what === 'trash' && <TrashDialog items={ask.items} onClose={() => setAsk(null)} onYes={() => trash(ask.items).catch(giveUp(failure, setAsk))} />}
      {ask?.what === 'album' && <AlbumDialog items={ask.items} onClose={() => setAsk(null)} onPick={(a) => addTo(a, ask.items).catch(giveUp(failure, setAsk))} onRemove={(a) => removeFrom(a, ask.items).catch(giveUp(failure, setAsk))} />}
      {toast && (
        <div className="glass glass-dk toast" role="status">
          {toast.text}
          {toast.undo && (
            <button
              onClick={() => {
                toast.undo!()
                setToast(null)
              }}
            >
              {t.tlUndo}
            </button>
          )}
        </div>
      )}
      <SiteFooter />
    </>
  )
}

/** Bei einem Fehler das Fenster schliessen und die Auswahl behalten. */
const giveUp = (tell: (error: unknown) => void, close: (v: null) => void) => (error: unknown) => {
  close(null)
  tell(error)
}

interface TileProps {
  item: Item
  month: number
  on: boolean
  /** erstes Bild des Tages: trägt das Datum */
  first: boolean
  day: string
  act: (kind: 'open' | 'pick' | 'day', month: number, item: Item, shift: boolean) => void
}

const Tile = memo(function Tile({ item, month, on, first, day, act }: TileProps) {
  const { t } = useLang()
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null)
  const held = useRef(false) // das Loslassen nach langem Drücken ist kein Klick mehr
  const stop = () => {
    if (hold.current) clearTimeout(hold.current)
    hold.current = null
  }
  useEffect(() => stop, [])
  const name = `${item.video ? t.timelineVideo : t.timelinePhoto}, ${day}`
  const noMark = (e: MouseEvent) => e.shiftKey && e.preventDefault() // Umschalt-Klick markiert sonst Text
  return (
    <div className={`tl-tile${on ? ' on' : ''}`} style={{ flex: `${item.ratio} 1 calc(var(--row) * ${item.ratio})`, aspectRatio: String(item.ratio) }}>
      <button
        className="tl-hit"
        aria-label={name}
        onMouseDown={noMark}
        onPointerDown={(e) => {
          held.current = false
          if (e.pointerType === 'mouse') return
          hold.current = setTimeout(() => {
            held.current = true
            act('pick', month, item, false)
          }, HOLD)
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onPointerLeave={stop}
        onContextMenu={(e) => held.current && e.preventDefault()}
        onClick={(e) => {
          if (held.current) held.current = false
          else act('open', month, item, e.shiftKey)
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={imgUrl(item.id)} alt="" loading="lazy" decoding="async" draggable={false} />
      </button>
      <button className="tl-check" aria-pressed={on} aria-label={`${t.tlSelect}: ${name}`} onMouseDown={noMark} onClick={(e) => act('pick', month, item, e.shiftKey)}>
        <IconCheck />
      </button>
      {first && (
        <button className="tl-day glass glass-dk" title={t.tlSelectDay(day)} onClick={() => act('day', month, item, false)}>
          {day}
        </button>
      )}
      {item.video && <span className="tl-play glass glass-dk">▶ {t.timelineVideo}</span>}
    </div>
  )
})

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2 className="display" style={{ fontSize: 26, lineHeight: 1.1, margin: '0 0 12px' }}>
          {title}
        </h2>
        {children}
      </div>
    </div>
  )
}

function TrashDialog({ items, onClose, onYes }: { items: Item[]; onClose: () => void; onYes: () => Promise<void> }) {
  const { t } = useLang()
  const [busy, setBusy] = useState(false)
  const inAlbum = items.filter((p) => p.albums.length > 0).length
  return (
    <Dialog title={t.tlTrashTitle(items.length)} onClose={onClose}>
      <p style={{ margin: 0 }}>{t.tlTrashText}</p>
      {inAlbum > 0 && <p style={{ margin: '10px 0 0', color: '#ffd166' }}>{t.tlTrashInAlbum(inAlbum)}</p>}
      <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
        <button
          className="pill pill-red"
          autoFocus
          disabled={busy}
          onClick={() => {
            setBusy(true)
            onYes()
          }}
        >
          {t.tlTrash}
        </button>
        <button className="pill" onClick={onClose}>
          {t.tlCancel}
        </button>
      </div>
    </Dialog>
  )
}

function AlbumDialog({ items, onClose, onPick, onRemove }: { items: Item[]; onClose: () => void; onPick: (a: AdminAlbum) => Promise<void>; onRemove: (a: AdminAlbum) => Promise<void> }) {
  const { t, lang } = useLang()
  const [albums, setAlbums] = useState<AdminAlbum[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [find, setFind] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    get<AdminAlbum[]>('/api/admin/albums').then((a) => setAlbums(a.filter((x) => !x.gone_at).sort((x, y) => y.title.localeCompare(x.title, 'de', { numeric: true }))), () => setFailed(true))
  }, [])
  const shown = (albums || []).filter((a) => `${a.title} ${a.title_de || ''} ${a.title_en || ''}`.toLowerCase().includes(find.trim().toLowerCase()))
  return (
    <Dialog title={t.tlAdd} onClose={onClose}>
      <input className="field" autoFocus placeholder={t.tlFindAlbum} aria-label={t.tlFindAlbum} value={find} onChange={(e) => setFind(e.target.value)} />
      {items.some((p) => p.video) && <p style={{ margin: '12px 0 0', fontSize: 14, color: 'var(--muted)' }}>{t.tlVideos}</p>}
      <div className="tl-albums">
        {failed ? t.timelineFailed : !albums ? t.loading : null}
        {shown.map((a) => {
          const name = pick(lang, a.title_de || a.title, a.title_en)
          const inside = items.filter((p) => p.albums.includes(a.id)).length
          return (
            <div key={a.id}>
            <button
              className="add"
              disabled={busy || inside === items.length}
              onClick={() => {
                setBusy(true)
                onPick(a)
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {a.cover_asset_id ? <img src={imgUrl(a.cover_asset_id)} alt="" loading="lazy" /> : <i />}
              <span>
                {name}
                <small>
                  {name !== a.title && `${a.title} · `}
                  {!a.is_visible ? t.searchHidden : a.groups.length ? t.tlSeenBy(a.groups.join(', ')) : t.tlOnlyYou}
                  {inside > 0 && <b> · {items.length === 1 ? t.tlInside : t.tlSomeInside(inside)}</b>}
                </small>
              </span>
            </button>
            {inside > 0 && (
              <button
                className="out"
                disabled={busy}
                aria-label={`${t.tlRemove}: ${name}`}
                onClick={() => {
                  setBusy(true)
                  onRemove(a)
                }}
              >
                {t.tlRemove}
              </button>
            )}
            </div>
          )
        })}
        {albums && !shown.length && t.searchNothing}
      </div>
      <button className="pill" onClick={onClose}>
        {t.tlCancel}
      </button>
    </Dialog>
  )
}

function Retry({ onClick }: { onClick: () => void }) {
  const { t } = useLang()
  return (
    <p style={{ margin: '0 20px 20px' }}>
      {t.timelineFailed}{' '}
      <button className="pill" onClick={onClick}>
        {t.timelineRetry}
      </button>
    </p>
  )
}

/** Hält den Platz eines Monats frei, der noch nicht geladen ist: Zeilen geschätzt aus der Anzahl bei 4:3. */
function Placeholder({ count }: { count: number }) {
  const width = window.innerWidth - 60
  const row = window.innerWidth <= 640 ? 110 : 200 // wie --row im CSS
  return <div aria-hidden="true" style={{ height: Math.ceil((count * row * 1.33) / width) * row }} />
}

/** `quiet`: darüber liegt ein Fenster, die Tasten gehören ihm. */
function Large({ item, go, onClose, onAsk, quiet }: { item: Item; go: (d: 1 | -1) => void; onClose: () => void; onAsk: (what: 'trash' | 'album') => void; quiet: boolean }) {
  const { t, lang } = useLang()
  const [info, setInfo] = useState<{ id: string; data: Info } | null>(null)
  const swipe = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = before
    }
  }, [])
  useEffect(() => {
    let alive = true
    get<Info>(`/api/admin/timeline/${item.id}`).then((data) => alive && setInfo({ id: item.id, data }), () => {})
    return () => {
      alive = false
    }
  }, [item.id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (quiet || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') onClose()
      // Im Video spulen die Pfeile
      else if (e.target instanceof HTMLVideoElement) return
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.key === 'ArrowRight') go(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const d = info?.id === item.id ? info.data : null
  const caption = d
    ? [
        new Date(`${d.date}Z`).toLocaleString(lang === 'de' ? 'de-CH' : 'en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }),
        [d.place, d.country && countryName(d.country, lang)].filter(Boolean).join(', '),
        exifLine({ exif: d.exif } as Photo),
      ].filter(Boolean).join(' · ')
    : '\u00a0'

  return (
    <div className="focus" role="dialog" aria-modal="true" aria-label={item.video ? t.timelineVideo : t.timelinePhoto}>
      <button className="scrim" aria-label={t.focusClose} onClick={onClose} />
      {item.video ? (
        <video key={item.id} className="photo" src={`/api/admin/video/${item.id}`} poster={imgUrl(item.id, 'preview')} controls autoPlay playsInline />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={item.id}
          className="photo"
          src={imgUrl(item.id, 'preview')}
          alt=""
          draggable={false}
          onPointerDown={(e) => (swipe.current = { x: e.clientX, y: e.clientY })}
          onPointerUp={(e) => {
            const s = swipe.current
            swipe.current = null
            if (!s) return
            const dx = e.clientX - s.x
            if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) go(dx < 0 ? 1 : -1)
          }}
        />
      )}
      <div className="bar">
        <button className="glass fround" aria-label={t.prev} onClick={() => go(-1)}>
          <IconPrev />
        </button>
        <button className="glass fround" aria-label={t.tlAdd} title={t.tlAdd} onClick={() => onAsk('album')}>
          <IconAlbum size={20} />
        </button>
        <button className="glass fround" aria-label={t.tlTrash} title={t.tlTrash} onClick={() => onAsk('trash')}>
          <IconTrash size={20} />
        </button>
        <button className="glass fround" aria-label={t.next} onClick={() => go(1)}>
          <IconNext />
        </button>
      </div>
      <div className="caption">
        {caption}
        {d?.albums.map((a) => (
          <span key={a.id}>
            {' · '}
            <Link href={`/album/${a.id}?focus=${item.id}`}>{pick(lang, a.title, a.title_en)}</Link>
          </span>
        ))}
      </div>
      {!item.video && (
        <a className="glass fround save" href={`/api/download/${item.id}`} download aria-label={t.download} title={t.download}>
          <IconDownload />
        </a>
      )}
      <button className="glass fround close" aria-label={t.focusClose} onClick={onClose}>
        <IconClose />
      </button>
    </div>
  )
}
