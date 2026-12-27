'use client'

import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Album } from '@/types'
import { isPublishable, PUBLISH_PREFIX } from '@/lib/albumText'

type Filter = 'publish' | 'visible' | 'all'
const FILTERS: [Filter, string][] = [
  ['publish', `${PUBLISH_PREFIX}… und sichtbare`],
  ['visible', 'Nur sichtbare'],
  ['all', 'Alle'],
]

function matches(album: Album, filter: Filter): boolean {
  if (filter === 'all') return true
  if (album.gone_at) return false
  if (filter === 'visible') return !!album.is_visible
  return !!album.is_visible || isPublishable(album.title)
}

// Muss zu LOTTERY_MIN in src/lib/lottery.ts passen (dort serverseitig massgebend)
const LOTTERY_MIN = 5

interface AdminAlbum extends Album {
  groups: string[]
  vote_count: number
  lottery_count: number
  sort_order: number
}

export default function AdminPage() {
  const router = useRouter()
  const [albums, setAlbums] = useState<AdminAlbum[]>([])
  const albumsRef = useRef<AdminAlbum[]>([])
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<string | null>(null)
  const dragItem = useRef<number | null>(null)
  const [filter, setFilterState] = useState<Filter>('publish')

  useEffect(() => {
    const saved = localStorage.getItem('adminAlbumFilter')
    if (saved === 'publish' || saved === 'visible' || saved === 'all') setFilterState(saved)
  }, [])
  const setFilter = (f: Filter) => {
    setFilterState(f)
    localStorage.setItem('adminAlbumFilter', f)
  }
  const shown = albums.filter((a) => matches(a, filter))

  const loadAlbums = () => {
    fetch('/api/admin/albums')
      .then(r => {
        if (r.status === 401) { router.push('/admin/login'); return [] }
        return r.json()
      })
      .then(data => {
        if (Array.isArray(data)) {
          const sorted = data.sort((a: AdminAlbum, b: AdminAlbum) => (a.sort_order ?? 9999) - (b.sort_order ?? 9999))
          setAlbums(sorted)
          albumsRef.current = sorted
        }
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => { loadAlbums() }, [])

  const handleSync = async () => {
    setSyncing(true)
    setSyncResult(null)
    const res = await fetch('/api/admin/sync', { method: 'POST' })
    if (res.ok) {
      const data = await res.json()
      setSyncResult(`${data.synced} Alben synchronisiert`)
      loadAlbums()
    } else if (res.status === 401) {
      router.push('/admin/login')
    }
    setSyncing(false)
  }

  const handleLogout = async () => {
    await fetch('/api/admin/logout', { method: 'POST' })
    router.push('/admin/login')
  }

  const toggleField = async (album: AdminAlbum, field: string, value: boolean) => {
    const res = await fetch(`/api/admin/albums/${album.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [field]: value }),
    })
    if (!res.ok) alert((await res.json().catch(() => ({}))).error || 'Fehler beim Speichern')
    loadAlbums()
  }

  const handleDragStart = (index: number) => { dragItem.current = index }

  // Gezogen wird in der gefilterten Liste; die ausgeblendeten Alben behalten ihre Plätze.
  const handleDragEnter = (index: number) => {
    if (dragItem.current === null || dragItem.current === index) return
    const from = dragItem.current
    setAlbums(prev => {
      const slots = prev.map((a, i) => (matches(a, filter) ? i : -1)).filter((i) => i >= 0)
      const sub = slots.map((i) => prev[i])
      const dragged = sub.splice(from, 1)[0]
      sub.splice(index, 0, dragged)
      const arr = [...prev]
      slots.forEach((slot, j) => { arr[slot] = sub[j] })
      albumsRef.current = arr
      return arr
    })
    dragItem.current = index
  }

  const handleDragEnd = async () => {
    const updates = albumsRef.current.map((album, index) => ({ id: album.id, sort_order: index }))
    await fetch('/api/admin/albums/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: updates }),
    })
    dragItem.current = null
  }

  return (
    <div className="min-h-screen bg-surface">
      <header className="border-b border-surface-3 px-8 py-5 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <h1 className="font-display text-2xl text-accent tracking-widest">ADMIN</h1>
          <div className="h-4 w-px bg-surface-3" />
          <Link href="/" className="text-text-muted text-sm hover:text-accent transition-colors">zur Website</Link>
          <Link href="/admin/gruppen" className="text-text-muted text-sm hover:text-accent transition-colors">Gruppen</Link>
        </div>
        <button onClick={handleLogout} className="text-text-muted text-sm hover:text-text-primary transition-colors">Abmelden</button>
      </header>

      <main className="px-8 py-8 max-w-7xl mx-auto">
        <div className="flex items-center gap-4 mb-8">
          <button onClick={handleSync} disabled={syncing} className="btn-primary text-sm py-2 disabled:opacity-50">
            {syncing ? 'Synchronisiere...' : 'Alben von Immich synchronisieren'}
          </button>
          {syncResult && <span className="text-green-400 text-sm">{syncResult}</span>}
          <span className="text-text-muted text-xs ml-4">Zeilen ziehen zum Sortieren</span>
          <div className="ml-auto flex gap-1">
            {FILTERS.map(([f, label]) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1 text-xs border transition-colors ${filter === f ? 'border-accent text-accent' : 'border-surface-3 text-text-muted hover:text-text-secondary'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="text-text-muted animate-pulse">Laden...</div>
        ) : albums.length === 0 ? (
          <div className="text-text-muted">Keine Alben gefunden. Synchronisiere zuerst von Immich.</div>
        ) : shown.length === 0 ? (
          <div className="text-text-muted">
            Kein Album passt zum Filter. Alben für die Website in Immich mit «{PUBLISH_PREFIX}» beginnen lassen (z.B. {PUBLISH_PREFIX}island) und neu synchronisieren.
          </div>
        ) : (
          <div className="space-y-1">
            <div className="grid grid-cols-12 gap-4 px-4 py-2 text-text-muted text-xs uppercase tracking-widest">
              <div className="col-span-1"></div>
              <div className="col-span-3">Album</div>
              <div className="col-span-1 text-center">Fotos</div>
              <div className="col-span-1 text-center">Sichtbar</div>
              <div className="col-span-1 text-center">Bewerten offen</div>
              <div className="col-span-1 text-center">Verlosung</div>
              <div className="col-span-3">Verlosung bis</div>
              <div className="col-span-1 text-center">Stimmen</div>
            </div>
            {shown.map((album, index) => (
              <AlbumRow
                key={album.id}
                album={album}
                onToggleVisible={() => toggleField(album, 'is_visible', !album.is_visible)}
                onToggleVoting={() => toggleField(album, 'voting_enabled', !album.voting_enabled)}
                onToggleLottery={() => toggleField(album, 'lottery_enabled', !album.lottery_enabled)}
                onUpdated={loadAlbums}
                onDragStart={() => handleDragStart(index)}
                onDragEnter={() => handleDragEnter(index)}
                onDragEnd={handleDragEnd}
                isDragging={dragItem.current === index}
              />
            ))}
          </div>
        )}
      </main>
    </div>
  )
}

function AlbumRow({ album, onToggleVisible, onToggleVoting, onToggleLottery, onUpdated, onDragStart, onDragEnter, onDragEnd, isDragging }: {
  album: AdminAlbum
  onToggleVisible: () => void
  onToggleVoting: () => void
  onToggleLottery: () => void
  onUpdated: () => void
  onDragStart: () => void
  onDragEnter: () => void
  onDragEnd: () => void
  isDragging: boolean
}) {
  const [end, setEnd] = useState(album.lottery_end || '')
  useEffect(() => setEnd(album.lottery_end || ''), [album.lottery_end])

  const saveEnd = async (value: string) => {
    setEnd(value)
    await fetch(`/api/admin/albums/${album.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lottery_end: value || null }),
    })
    onUpdated()
  }

  const missing = Math.max(0, LOTTERY_MIN - album.lottery_count)
  const lotteryState = album.lottery_drawn
    ? { label: 'Gezogen', color: 'text-text-muted' }
    : missing > 0
      ? { label: `Noch ${missing} bis zur Anzeige`, color: 'text-yellow-400' }
      : { label: 'Öffentlich sichtbar', color: 'text-green-400' }

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnter={onDragEnter}
      onDragEnd={onDragEnd}
      onDragOver={e => e.preventDefault()}
      className={`grid grid-cols-12 gap-4 px-4 py-3 bg-surface-1 border items-center transition-all select-none ${isDragging ? 'opacity-40 border-accent' : 'border-surface-3'}`}
    >
      <div className="col-span-1 flex items-center gap-2">
        <span className="text-text-muted cursor-grab active:cursor-grabbing text-lg">⠿</span>
        {album.cover_asset_id && <img src={`/api/proxy/thumbnail/${album.cover_asset_id}`} alt="" className="w-8 h-8 object-cover" />}
      </div>
      <div className="col-span-3">
        {album.title_de ? (
          <p className="text-text-primary text-sm font-medium truncate">{album.title_de}</p>
        ) : (
          <Link href={`/admin/albums/${album.id}`} className="text-yellow-400 text-sm font-medium hover:underline">Titel fehlt</Link>
        )}
        <p className="text-text-muted text-xs truncate">
          {!!album.gone_at && <span className="text-red-400">Nicht mehr in Immich · </span>}
          {album.title}
          {album.title_de && !album.title_en && <span className="text-yellow-400"> · EN fehlt</span>}
        </p>
        <Link href={`/admin/albums/${album.id}`} className={`block text-xs truncate hover:underline ${album.groups.length ? 'text-text-secondary' : album.is_visible ? 'text-yellow-400' : 'text-text-muted'}`}>
          {album.groups.length ? `Für: ${album.groups.join(', ')}` : 'Für: nur dich'}
        </Link>
      </div>
      <div className="col-span-1 text-center text-text-secondary text-sm">{album.asset_count}</div>
      <div className="col-span-1 flex justify-center">
        <Toggle value={!!album.is_visible} onChange={onToggleVisible} />
      </div>
      <div className="col-span-1 flex justify-center">
        <Toggle value={!!album.voting_enabled} onChange={onToggleVoting} />
      </div>
      <div className="col-span-1 flex flex-col items-center gap-1">
        <Toggle value={!!album.lottery_enabled} onChange={onToggleLottery} />
        {!!album.lottery_enabled && <span className="text-xs text-text-muted">{album.lottery_count} TN</span>}
      </div>
      <div className="col-span-3">
        {album.lottery_enabled ? (
          <div className="space-y-1">
            <input
              type="date"
              value={end}
              disabled={!!album.lottery_drawn}
              onChange={e => saveEnd(e.target.value)}
              className="bg-surface-2 border border-surface-3 px-2 py-1 text-xs text-text-primary focus:outline-none focus:border-accent disabled:opacity-50"
            />
            <div className={`text-xs ${lotteryState.color}`}>{lotteryState.label}</div>
          </div>
        ) : (
          <span className="text-text-muted text-xs">–</span>
        )}
      </div>
      <div className="col-span-1 text-center flex flex-col items-center gap-1">
        <span className="text-accent font-display text-lg">{album.vote_count}</span>
        <Link href={`/admin/albums/${album.id}`} className="text-text-muted text-xs hover:text-accent">Detail</Link>
      </div>
    </div>
  )
}

function Toggle({ value, onChange }: { value: boolean; onChange: () => void }) {
  return (
    <button onClick={onChange} className={`w-10 h-5 relative transition-colors ${value ? 'bg-accent' : 'bg-surface-3'}`}>
      <span className={`absolute top-0.5 w-4 h-4 bg-surface transition-all ${value ? 'left-5' : 'left-0.5'}`} />
    </button>
  )
}
