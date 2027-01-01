'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'

interface Group {
  id: number
  name: string
  is_public: number
}

interface PhotoRow {
  id: string
  credit: string | null
  /** Besitzer in Immich */
  owner: string | null
  video: boolean
  contributed: boolean // über die Website hochgeladen
  /** null = wie Album. `follows`: folgt dem Album, plus `groups`, ohne `hidden`; sonst sehen es genau `groups`. */
  rights: { follows: boolean; groups: number[]; hidden: number[] } | null
}

/** Weicht das Bild von den Gruppen dieses Albums ab? */
function deviation(p: PhotoRow, album: number[]): { more: number[]; less: number[] } {
  if (!p.rights) return { more: [], less: [] }
  const { follows, groups, hidden } = p.rights
  return { more: groups.filter((g) => !album.includes(g)), less: album.filter((g) => !groups.includes(g) && (!follows || hidden.includes(g))) }
}

async function send(url: string, method: string, body: unknown): Promise<string | null> {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
  if (r?.ok) return null
  return (await r?.json().catch(() => null))?.error || 'Fehler beim Speichern'
}

/** Gruppen des Albums ankreuzen; gespeichert wird sofort. */
export function AlbumGroups({ albumId, visible, onSaved }: { albumId: string; visible: boolean; onSaved: () => void }) {
  const [groups, setGroups] = useState<Group[]>([])
  const [chosen, setChosen] = useState<number[] | null>(null)
  const [contribute, setContribute] = useState<number[]>([])
  const [uploadReady, setUploadReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await fetch(`/api/admin/albums/${albumId}/groups`)
    if (!r.ok) return
    const data = await r.json()
    setGroups(data.groups)
    setChosen(data.chosen)
    setContribute(data.contribute)
    setUploadReady(data.uploadReady)
  }, [albumId])
  useEffect(() => {
    load()
  }, [load])

  if (!chosen) return null
  const toggle = async (id: number) => {
    const next = chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id]
    setChosen(next)
    setContribute((cur) => cur.filter((c) => next.includes(c)))
    const err = await send(`/api/admin/albums/${albumId}/groups`, 'PUT', { groupIds: next })
    setError(err)
    if (err) load()
    else onSaved()
  }
  const toggleContribute = async (id: number) => {
    const next = contribute.includes(id) ? contribute.filter((c) => c !== id) : [...contribute, id]
    setContribute(next)
    const err = await send(`/api/admin/albums/${albumId}/groups`, 'PUT', { groupIds: chosen, contributeIds: next })
    setError(err)
    if (err) load()
  }
  const own = groups.filter((g) => !g.is_public && chosen.includes(g.id))
  const isPublic = groups.some((g) => g.is_public && chosen.includes(g.id))

  return (
    <section className="mb-8 bg-surface-1 border border-surface-3 p-5">
      <p className="text-text-muted text-xs uppercase tracking-widest mb-3">Wer sieht dieses Album?</p>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {groups.map((g) => (
          <label key={g.id} className="flex items-center gap-2 text-sm text-text-primary cursor-pointer">
            <input type="checkbox" checked={chosen.includes(g.id)} onChange={() => toggle(g.id)} />
            {g.name}
          </label>
        ))}
        <Link href="/admin/gruppen" className="text-text-muted text-sm hover:text-accent">
          Gruppen verwalten
        </Link>
      </div>
      <p className={`text-xs mt-3 ${chosen.length === 0 && visible ? 'text-yellow-400' : 'text-text-muted'}`}>
        {chosen.length === 0 ? 'Keine Gruppe gewählt: Nur du siehst das Album.' : isPublic ? 'Alle sehen dieses Album, auch ohne Konto.' : 'Nur angemeldete Mitglieder der gewählten Gruppen sehen dieses Album.'}
        {!visible && ' Das Album ist noch nicht sichtbar geschaltet.'}
        {' '}Einzelne Bilder können unten davon abweichen.
      </p>
      {own.length > 0 && (
        <div className="mt-5">
          <p className="text-text-muted text-xs uppercase tracking-widest mb-3">Wer darf Fotos und Videos beitragen?</p>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {own.map((g) => (
              <label key={g.id} className="flex items-center gap-2 text-sm text-text-primary cursor-pointer">
                <input type="checkbox" disabled={!uploadReady && !contribute.includes(g.id)} checked={contribute.includes(g.id)} onChange={() => toggleContribute(g.id)} />
                {g.name}
              </label>
            ))}
          </div>
          <p className={`text-xs mt-3 ${uploadReady ? 'text-text-muted' : 'text-yellow-400'}`}>
            {uploadReady
              ? 'Mitglieder sehen im Album «Fotos und Videos hinzufügen» und legen selbst fest, wer ihre Beiträge sieht. Du siehst immer alle.'
              : 'Das Hochladen ist noch nicht eingerichtet: Auf dem Server fehlt IMMICH_UPLOAD_API_KEY.'}
          </p>
        </div>
      )}
      {error && <p className="text-red-400 text-xs mt-2">{error}</p>}
    </section>
  )
}

type Show = 'all' | 'custom' | 'credit' | 'contributed'
const PAGE = 200

/** Bilder mehrfach auswählen und festlegen, wer sie sieht und von wem sie sind. */
export function PhotoRights({ albumId, version }: { albumId: string; version: number }) {
  const [photos, setPhotos] = useState<PhotoRow[] | null>(null)
  const [groups, setGroups] = useState<Group[]>([])
  const [stale, setStale] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [show, setShow] = useState<Show>('all')
  const [limit, setLimit] = useState(PAGE)
  const [album, setAlbum] = useState<number[]>([]) // Gruppen, die das Album sehen
  const [credit, setCredit] = useState('')
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const last = useRef<number | null>(null)

  const load = useCallback(async () => {
    const [p, g] = await Promise.all([fetch(`/api/admin/albums/${albumId}/photos`), fetch(`/api/admin/albums/${albumId}/groups`)])
    if (!p.ok || !g.ok) {
      setMessage({ text: 'Die Bilder konnten nicht geladen werden.', bad: true })
      return
    }
    const data = await p.json()
    setPhotos(data.photos)
    setStale(data.stale)
    const { groups, chosen } = await g.json()
    setGroups(groups)
    setAlbum(chosen)
  }, [albumId])
  useEffect(() => {
    load()
  }, [load, version])

  const differs = useCallback((p: PhotoRow) => { const d = deviation(p, album); return d.more.length + d.less.length > 0 }, [album])
  const shown = useMemo(() => (photos || []).filter((p) => (show === 'custom' ? differs(p) : show === 'credit' ? p.credit !== null : show === 'contributed' ? p.contributed : true)), [photos, show, differs])
  const names = useMemo(() => Array.from(new Set((photos || []).map((p) => p.credit).filter(Boolean))) as string[], [photos])
  const nameOf = (id: number) => groups.find((g) => g.id === id)?.name || '?'

  const click = (index: number, shift: boolean) => {
    setSelected((cur) => {
      const next = new Set(cur)
      const id = shown[index].id
      if (shift && last.current !== null) {
        const [a, b] = [Math.min(last.current, index), Math.max(last.current, index)]
        for (const p of shown.slice(a, b + 1)) next.add(p.id)
      } else if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    if (!shift) last.current = index
  }
  const switchShow = (s: Show) => {
    setShow(s)
    setSelected(new Set())
    setLimit(PAGE)
    last.current = null
  }

  const apply = async (body: { groups?: number[] | null; change?: string; group?: number; credit?: string | null }, text: string) => {
    setBusy(true)
    const n = selected.size
    const err = await send('/api/admin/photos', 'POST', { assetIds: Array.from(selected), ...body })
    if (!err) {
      await load()
      // Nach einem Häkchen bleibt die Auswahl, damit man das nächste setzen oder es zurücknehmen kann
      if (!body.change) setSelected(new Set())
    }
    setMessage(err ? { text: err, bad: true } : { text: `${n} ${n === 1 ? 'Bild' : 'Bilder'}: ${text}` })
    setBusy(false)
  }

  const chosenContributions = (photos || []).filter((p) => p.contributed && selected.has(p.id))
  const remove = async () => {
    const n = chosenContributions.length
    if (!confirm(`${n} ${n === 1 ? 'Beitrag' : 'Beiträge'} mit allen Stimmen löschen? In Immich liegen die Dateien danach im Papierkorb von «Gäste».`)) return
    setBusy(true)
    const err = await send('/api/admin/photos', 'DELETE', { assetIds: chosenContributions.map((p) => p.id) })
    await load()
    setSelected(new Set())
    setMessage(err ? { text: err, bad: true } : { text: `${n} ${n === 1 ? 'Beitrag' : 'Beiträge'} gelöscht` })
    setBusy(false)
  }

  // Beiträge nicht: Ausserhalb eines Albums sähe sie niemand mehr, auch nicht, wer sie hochgeladen hat
  const chosenOwn = (photos || []).filter((p) => !p.contributed && selected.has(p.id))
  const takeOut = async () => {
    const n = chosenOwn.length
    const what = `${n} ${n === 1 ? 'Bild' : 'Bilder'}`
    if (!confirm(`${what} aus diesem Album entfernen? In Immich ${n === 1 ? 'bleibt es' : 'bleiben sie'} erhalten.`)) return
    setBusy(true)
    const err = await send('/api/admin/timeline', 'POST', { action: 'unalbum', ids: chosenOwn.map((p) => p.id), albumId: Number(albumId) })
    await load()
    if (!err) setSelected(new Set())
    const known: Record<string, string> = { no_key: 'Auf dem Server fehlt IMMICH_EDIT_API_KEY.', key_rights: 'Immich hat abgelehnt: IMMICH_EDIT_API_KEY braucht albumAsset.delete.', immich: 'Immich antwortet nicht.', Unauthorized: 'Stelle auf der Website «Ansehen als» zuerst auf «Admin (alles)».' }
    setMessage(err ? { text: known[err] || err, bad: true } : { text: `${what} aus dem Album entfernt` })
    setBusy(false)
  }

  if (!photos) return <p className={`py-8 text-center ${message ? 'text-red-400' : 'text-text-muted'}`}>{message?.text || 'Laden…'}</p>

  const chip = (on: boolean) => `px-3 py-1 text-xs border transition-colors ${on ? 'border-accent text-accent' : 'border-surface-3 text-text-muted hover:text-text-secondary'}`
  const none = selected.size === 0 || busy

  // Je Gruppe, bei wie vielen gewählten Bildern sie dazukommt oder ausgenommen ist
  const chosen = photos.filter((p) => selected.has(p.id))
  const deviations = chosen.map((p) => deviation(p, album))
  const count = (key: 'more' | 'less', id: number) => deviations.filter((d) => d[key].includes(id)).length
  // Was öffentlich ist, sehen alle: Andere Gruppen dazunehmen oder ausnehmen ändert dann nichts
  const publicId = groups.find((g) => g.is_public)?.id
  const isPublic = publicId !== undefined && (album.includes(publicId) ? count('less', publicId) === 0 : chosen.length > 0 && count('more', publicId) === chosen.length)
  const rows = (['more', 'less'] as const).map((key) => ({
    key,
    title: key === 'more' ? 'Zusätzlich sichtbar für' : 'Nicht sichtbar für',
    groups: groups.filter((g) => album.includes(g.id) === (key === 'less') && (!isPublic || g.is_public || count(key, g.id) > 0)),
  }))
  const flip = (key: 'more' | 'less', g: Group, all: boolean) =>
    apply({ change: key === 'more' ? (all ? 'unshow' : 'show') : all ? 'unhide' : 'hide', group: g.id }, `${(key === 'more') !== all ? 'sichtbar' : 'nicht sichtbar'} für ${g.name}`)

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <button className={chip(show === 'all')} onClick={() => switchShow('all')}>Alle ({photos.length})</button>
        <button className={chip(show === 'custom')} onClick={() => switchShow('custom')}>Abweichend vom Album ({photos.filter(differs).length})</button>
        <button className={chip(show === 'credit')} onClick={() => switchShow('credit')}>Anderer Name ({photos.filter((p) => p.credit !== null).length})</button>
        {photos.some((p) => p.contributed) && (
          <button className={chip(show === 'contributed')} onClick={() => switchShow('contributed')}>Beiträge ({photos.filter((p) => p.contributed).length})</button>
        )}
        <span className="text-text-muted text-xs ml-2">Anklicken wählt aus, mit Umschalttaste einen ganzen Bereich.</span>
      </div>
      {stale && <p className="text-yellow-400 text-xs mb-3">Immich antwortet nicht; gezeigt wird der letzte bekannte Stand.</p>}

      <div className="sticky top-0 z-10 bg-surface-1 border border-surface-3 p-4 mb-4 space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-text-primary">{selected.size} ausgewählt</span>
          <button className="text-text-muted hover:text-accent text-xs" onClick={() => setSelected(new Set(shown.map((p) => p.id)))}>alle {shown.length} auswählen</button>
          <button className="text-text-muted hover:text-accent text-xs" onClick={() => setSelected(new Set())}>Auswahl aufheben</button>
          {chosenOwn.length > 0 && (
            <button className="text-red-400 text-xs disabled:opacity-50" disabled={busy} onClick={takeOut}>
              {chosenOwn.length === selected.size ? 'Aus Album entfernen' : `${chosenOwn.length} davon aus Album entfernen`}
            </button>
          )}
          {chosenContributions.length > 0 && (
            <button className="text-red-400 text-xs disabled:opacity-50" disabled={busy} onClick={remove}>
              {chosenContributions.length === selected.size ? 'Beiträge löschen' : `${chosenContributions.length} Beiträge davon löschen`}
            </button>
          )}
          {message && <span className={`text-xs ${message.bad ? 'text-red-400' : 'text-green-400'}`}>{message.text}</span>}
        </div>
        {rows.filter((r) => r.groups.length > 0).map((r) => (
          <div key={r.key} role="group" aria-label={r.title} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="text-text-muted w-44">{r.title}:</span>
            {r.groups.map((g) => {
              const n = count(r.key, g.id)
              const all = n > 0 && n === chosen.length
              return (
                <label key={g.id} className={`flex items-center gap-2 text-text-primary ${none ? 'opacity-50' : 'cursor-pointer'}`}>
                  <input type="checkbox" disabled={none} checked={all} ref={(el) => { if (el) el.indeterminate = n > 0 && !all }} onChange={() => flip(r.key, g, all)} />
                  {g.name}
                  {n > 0 && !all && <span className="text-text-muted text-xs">({n} von {chosen.length})</span>}
                </label>
              )
            })}
          </div>
        ))}
        {isPublic && groups.length > 1 && <p className="text-text-muted text-xs">Öffentliche Fotos sehen alle, darum steht hier keine andere Gruppe.</p>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="text-text-muted w-44">Alles auf einmal:</span>
          <button className="btn-secondary text-xs py-1.5 px-4 disabled:opacity-50" disabled={none} onClick={() => apply({ groups: null }, 'wie das Album')}>Wie Album</button>
          <button className="btn-secondary text-xs py-1.5 px-4 disabled:opacity-50" disabled={none} onClick={() => apply({ groups: [] }, 'nur für dich')}>Nur ich</button>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label htmlFor="credit" className="text-text-muted w-44">Foto von:</label>
          <input id="credit" list="credit-names" value={credit} maxLength={80} onChange={(e) => setCredit(e.target.value)} className="bg-surface-2 border border-surface-3 px-3 py-1.5 text-sm text-text-primary focus:outline-none focus:border-accent" />
          <datalist id="credit-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
          <button className="btn-primary text-xs py-1.5 px-4 disabled:opacity-50" disabled={none || !credit.trim()} onClick={() => apply({ credit: credit.trim() }, `Foto von ${credit.trim()}`)}>Namen setzen</button>
          <button className="btn-secondary text-xs py-1.5 px-4 disabled:opacity-50" disabled={none} onClick={() => apply({ credit: null }, 'Name aus Immich')}>Name aus Immich</button>
        </div>
      </div>

      {shown.length === 0 && <p className="text-text-muted py-8 text-center">Keine Bilder</p>}
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
        {shown.slice(0, limit).map((p, i) => {
          const on = selected.has(p.id)
          return (
            <button key={p.id} aria-pressed={on} onClick={(e) => click(i, e.shiftKey)} className={`relative block text-left border-2 ${on ? 'border-accent' : 'border-transparent'}`} style={{ userSelect: 'none' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/proxy/thumbnail/${p.id}`} alt="" loading="lazy" draggable={false} className="w-full object-cover bg-surface-2" style={{ aspectRatio: '4 / 3' }} />
              {p.video && <span className="absolute top-1 right-1 px-1.5 text-xs text-white bg-black/60 rounded">▶ Video</span>}
              <span className="block px-1 py-1 text-xs truncate">
                {p.rights && !p.rights.follows && p.rights.groups.length === 0 ? (
                  <span className="text-red-400">nur ich</span>
                ) : differs(p) ? (
                  <>
                    {deviation(p, album).more.map((g) => <span key={g} className="text-green-400">+ {nameOf(g)} </span>)}
                    {deviation(p, album).less.map((g) => <span key={g} className="text-red-400">− {nameOf(g)} </span>)}
                  </>
                ) : (
                  <span className="text-text-muted">wie Album</span>
                )}
                {(p.credit || p.owner) && <span className="text-text-secondary"> · {p.credit || p.owner}</span>}
              </span>
            </button>
          )
        })}
      </div>
      {shown.length > limit && (
        <p className="text-center py-6">
          <button className="btn-secondary text-xs py-1.5 px-4" onClick={() => setLimit(limit + PAGE)}>Weitere zeigen ({shown.length - limit})</button>
        </p>
      )}
    </div>
  )
}
