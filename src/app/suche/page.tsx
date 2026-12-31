'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLang } from '@/lib/LanguageContext'
import { useSession } from '@/lib/SessionContext'
import { pick } from '@/lib/albumText'
import { countryName } from '@/lib/countries'
import { EMOJI, Stats } from '@/lib/photo'
import { byText, Category, Filters, Found, fromQuery, NO_FILTERS, search, SearchAlbum, toQuery } from '@/lib/searchFilter'
import { ActiveFilters, FilterPanel } from '@/components/Filters'
import { Focus } from '@/components/Focus'
import { IconCheck, IconClose, IconFilter, IconSearch, SiteFooter, SiteHeader } from '@/components/ui'
import { SelectionBar, useSelection } from '@/components/Selection'
import { Wall } from '@/components/Wall'

const PAGE = 120 // so viele Kacheln kommen beim Scrollen jeweils dazu
const NO_LEVELS = {} // alle Kacheln gleich gross

interface Data {
  photos: Found[]
  albums: SearchAlbum[]
}

export default function SearchPage() {
  const { t, lang } = useLang()
  const { user, ready, openLogin } = useSession()
  const [data, setData] = useState<Data | null>(null)
  const [failed, setFailed] = useState(false)
  const [mine, setMine] = useState<Record<string, number>>({})
  const [favs, setFavs] = useState<Set<string>>(new Set())
  const [all, setAll] = useState<Stats>({})
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [draft, setDraft] = useState('')
  const [similar, setSimilar] = useState<{ key: string; ids: string[] | null } | null>(null) // ids null = Bildsuche fehlgeschlagen
  const [panel, setPanel] = useState(false) // nur am Handy: Filter als Blatt über den Treffern
  const [focusId, setFocusId] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const [toast, setToast] = useState<string | null>(null)

  // Die Suche steht in der Adresse, damit man sie als Link schicken kann
  useEffect(() => {
    const read = () => setFilters(fromQuery(window.location.search))
    read()
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [])
  const change = useCallback((next: Filters) => {
    setFilters(next)
    setLimit(PAGE)
    window.history.replaceState(null, '', window.location.pathname + toQuery(next))
  }, [])

  useEffect(() => {
    if (!ready) return
    let alive = true
    fetch('/api/search', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => {
        if (!alive) return
        setData({ photos: d.photos, albums: d.albums })
        setMine(d.mine)
        setFavs(new Set(d.favs))
        setAll(d.all)
        setFailed(false)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [ready, user?.email])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 3500)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!panel) return
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPanel(false)
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = before
      window.removeEventListener('keydown', onKey)
    }
  }, [panel])

  const label = useCallback(
    (c: Category, value: string): string => {
      if (c === 'album') {
        const a = data?.albums.find((x) => String(x.id) === value)
        return a ? pick(lang, a.title, a.title_en) + (a.hidden ? ` (${t.searchHidden})` : '') : '…'
      }
      if (c === 'type') return value === 'video' ? t.videosOnly : value === 'photo' ? t.photosOnly : value
      if (c === 'country') return countryName(value, lang)
      if (c === 'level') return value === '0' ? t.unrated : `${EMOJI[Number(value)] || ''} ${t.names[Number(value)] || value}`
      if (c === 'fav') return t.searchFavValue
      return value
    },
    [data, lang, t]
  )

  // Freitext fragt die Bildsuche von Immich; bis sie antwortet, stehen die wörtlichen Treffer da
  const inAlbums = (filters.picked.album || []).map(Number)
  const textKey = filters.text ? `${lang}|${user?.email || ''}|${inAlbums}|${filters.text}` : ''
  useEffect(() => setDraft(filters.text), [filters.text])
  useEffect(() => {
    if (!textKey || !ready) return
    const stop = new AbortController()
    fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: filters.text, lang, albums: inAlbums }), signal: stop.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => setSimilar({ key: textKey, ids: d.ids }))
      .catch(() => !stop.signal.aborted && setSimilar({ key: textKey, ids: null }))
    return () => stop.abort()
  }, [textKey, ready]) // eslint-disable-line react-hooks/exhaustive-deps
  const answer = similar?.key === textKey ? similar : null
  const searching = !!textKey && !answer

  const found = useMemo(
    () =>
      byText(data?.photos || [], filters.text, answer?.ids || null, (p) => [
        ...p.tags,
        ...p.people,
        p.by,
        p.exif.camera || '',
        p.place || '',
        p.country || '',
        p.country ? countryName(p.country, lang) : '',
        ...p.albums.map((id) => data?.albums.find((a) => a.id === id)).map((a) => (a ? pick(lang, a.title, a.title_en) : '')),
      ]),
    [data, filters.text, answer, lang]
  )
  const result = useMemo(() => search(found.photos, filters, { mine, favs }), [found, filters, mine, favs])
  const videos = useMemo(() => result.photos.filter((p) => p.video).length, [result])
  const shown = useMemo(() => result.photos.slice(0, limit), [result, limit])

  // Weitere Kacheln, sobald das Ende der Liste in die Nähe kommt
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!end.current || shown.length >= result.photos.length) return
    const watch = new IntersectionObserver((e) => e[0].isIntersecting && setLimit((n) => n + PAGE), { rootMargin: '1200px' })
    watch.observe(end.current)
    return () => watch.disconnect()
  }, [shown, result])

  const index = focusId ? result.photos.findIndex((p) => p.id === focusId) : -1
  const focused = index >= 0 ? result.photos[index] : null
  const selection = useSelection(result.photos, !!focused || panel)
  const albumOf = (p: Found) => data?.albums.find((a) => p.albums.includes(a.id) && a.open)?.id ?? p.albums[0]
  const canRate = !!focused && !!data?.albums.some((a) => focused.albums.includes(a.id) && a.open)

  const applyVote = (id: string, prev: number, value: number) => {
    setMine((m) => {
      const n = { ...m }
      if (value) n[id] = value
      else delete n[id]
      return n
    })
    setAll((a) => {
      const c = [...(a[id] || [0, 0, 0, 0])] as Stats[string]
      if (prev) c[prev - 1] = Math.max(0, c[prev - 1] - 1)
      if (value) c[value - 1]++
      return { ...a, [id]: c }
    })
  }
  const post = (url: string, body: unknown) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)))

  const rate = (id: string, value: number) => {
    const photo = data?.photos.find((p) => p.id === id)
    const prev = mine[id] || 0
    if (!photo || prev === value) return
    applyVote(id, prev, value)
    post(`/api/albums/${albumOf(photo)}/ratings`, { assetId: id, value }).catch((status) => {
      applyVote(id, value, prev)
      setToast(status === 403 ? t.votingClosed : status === 429 ? t.tooMany : t.errorGeneric)
    })
  }

  const toggleFav = (id: string) => {
    if (!user) return openLogin('fav')
    const photo = data?.photos.find((p) => p.id === id)
    if (!photo) return
    const on = !favs.has(id)
    const flip = (to: boolean) =>
      setFavs((f) => {
        const n = new Set(f)
        if (to) n.add(id)
        else n.delete(id)
        return n
      })
    flip(on)
    post('/api/favorites', { albumId: albumOf(photo), assetId: id, on })
      // Ein Herz auf einem unbewerteten Bild hat serverseitig «Sackstark» gesetzt
      .then((d) => d.rating && applyVote(id, 0, d.rating))
      .catch(() => {
        flip(!on)
        setToast(t.errorGeneric)
      })
  }

  return (
    <>
      <SiteHeader title={t.search} />
      <div className="search">
        <aside className={`search-side${panel ? ' open' : ''}`} aria-label={t.filter}>
          <div className="search-side-head">
            <span className="display">{t.filter}</span>
            <button className="pill icon" aria-label={t.close} onClick={() => setPanel(false)}>
              <IconClose size={18} />
            </button>
          </div>
          <div className="search-side-body">
            <ActiveFilters filters={filters} label={label} onChange={change} />
            <FilterPanel filters={filters} counts={result.counts} label={label} onChange={change} />
          </div>
          <div className="search-side-foot">
            <button className="pill pill-solid" onClick={() => setPanel(false)}>
              {t.searchShow(result.photos.length, videos)}
            </button>
          </div>
        </aside>

        <main className="search-main">
          <div className="search-head">
            <h1 className="display">{t.search}</h1>
            <span role="status">{!data || searching ? t.loading : t.photos(result.photos.length, videos) + (found.guess ? ` · ${t.searchGuess}` : '')}</span>
            {selection.possible && (
              <button className="pill search-select" aria-label={t.select} onClick={selection.start}>
                <IconCheck />
                <span className="txt">{t.select}</span>
              </button>
            )}
            <button className="pill search-open" onClick={() => setPanel(true)}>
              <IconFilter size={18} />
              {t.filter}
            </button>
          </div>
          <form
            className="search-form"
            role="search"
            onSubmit={(e) => {
              e.preventDefault()
              change({ ...filters, text: draft.trim().slice(0, 200) })
              ;(document.activeElement as HTMLElement | null)?.blur()
            }}
          >
            <input className="field" type="search" enterKeyHint="search" value={draft} maxLength={200} onChange={(e) => setDraft(e.target.value)} placeholder={t.searchPlaceholder} aria-label={t.search} />
            <button className="pill pill-solid" aria-label={t.search}>
              <IconSearch size={18} />
            </button>
          </form>
          {answer && !answer.ids && (
            <p className="search-note" role="alert">
              {t.searchTextFailed}
            </p>
          )}
          <div className="search-active">
            <ActiveFilters filters={filters} label={label} onChange={change} />
          </div>
          {failed ? (
            <p className="search-note">{t.errorGeneric}</p>
          ) : !data ? (
            <div className="albums" aria-busy="true" aria-label={t.loading}>
              {[...Array(9)].map((_, i) => (
                <div key={i} className="album-card shimmer" />
              ))}
            </div>
          ) : shown.length === 0 && searching ? null : shown.length === 0 ? (
            <p className="search-note">{data.photos.length === 0 ? t.searchEmpty : t.noneMatch}</p>
          ) : (
            // Antippen öffnet hier das Bild, statt es zu bewerten; bewertet wird in der Grossansicht
            <Wall photos={shown} levels={NO_LEVELS} mine={mine} favs={favs} canRate={false} onRate={rate} onFav={toggleFav} onFocus={setFocusId} selection={selection} />
          )}
          <div ref={end} />
          {ready && !user && data && (
            <p className="search-note">
              {t.signInForMore}{' '}
              <button className="f-more" onClick={() => openLogin()}>
                {t.signIn}
              </button>
            </p>
          )}
        </main>
      </div>
      <SiteFooter />

      {focused && (
        <Focus
          photos={result.photos}
          index={index}
          setIndex={(i) => setFocusId(result.photos[i].id)}
          onClose={() => setFocusId(null)}
          mine={mine}
          favs={favs}
          all={all}
          canRate={canRate}
          onRate={rate}
          onFav={toggleFav}
          albumLink={`/album/${albumOf(focused)}?focus=${focused.id}`}
        />
      )}
      <SelectionBar selection={selection} />
      {toast && (
        <div className="glass glass-dk toast" role="status">
          {toast}
        </div>
      )}
    </>
  )
}
