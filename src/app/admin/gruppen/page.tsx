'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

interface Member {
  email: string
  via: 'admin' | 'link'
  created_at: number
  last_login: number | null
}
interface Group {
  id: number
  name: string
  is_public: number
  can_download: number
  can_people: number
  is_default: number
  invite_token: string | null
  members: Member[]
}

const input = 'bg-surface-2 border border-surface-3 px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-accent'

export default function GroupsPage() {
  const router = useRouter()
  const [groups, setGroups] = useState<Group[] | null>(null)
  const [photographer, setPhotographer] = useState('')
  const [name, setName] = useState('')
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null)

  const load = useCallback(async () => {
    const r = await fetch('/api/admin/groups')
    if (r.status === 401) {
      router.push('/admin/login')
      return
    }
    const data = await r.json()
    setGroups(data.groups)
    setPhotographer(data.photographer)
  }, [router])
  useEffect(() => {
    load()
  }, [load])

  /** Schickt eine Änderung, lädt neu und meldet Fehler. */
  const act = async (url: string, method: string, body?: unknown, done?: string) => {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await r.json().catch(() => ({}))
    setMessage(r.ok ? (done ? { text: done } : null) : { text: data.error || 'Fehler beim Speichern', bad: true })
    if (r.ok) await load()
    return r.ok ? data : null
  }

  return (
    <div className="min-h-screen bg-surface">
      <header className="border-b border-surface-3 px-8 py-5 flex items-center gap-4">
        <Link href="/admin" className="text-text-muted hover:text-accent transition-colors text-sm">← Dashboard</Link>
        <div className="h-4 w-px bg-surface-3" />
        <h1 className="font-display text-xl text-text-primary">Gruppen</h1>
      </header>

      <main className="px-8 py-8 max-w-4xl mx-auto space-y-6">
        <p className="text-text-secondary text-sm">
          «Öffentlich» meint alle, auch ohne Konto. Mitglieder anderer Gruppen melden sich mit ihrer E-Mail-Adresse an; beim Eintragen geht keine Mail hinaus.
        </p>

        <form
          className="flex gap-3"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await act('/api/admin/groups', 'POST', { name })) setName('')
          }}
        >
          <input className={input + ' flex-1'} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Neue Gruppe, z.B. Mitreisende Svalbard" aria-label="Name der neuen Gruppe" />
          <button className="btn-primary text-sm py-2 disabled:opacity-50" disabled={!name.trim()}>Anlegen</button>
        </form>
        {message && <p className={`text-sm ${message.bad ? 'text-red-400' : 'text-green-400'}`} role="status">{message.text}</p>}

        {groups === null ? (
          <p className="text-text-muted">Laden…</p>
        ) : groups.filter((g) => !g.is_public).length === 0 ? (
          <p className="text-text-muted">Noch keine eigene Gruppe.</p>
        ) : (
          groups.filter((g) => !g.is_public).map((g) => <GroupCard key={g.id} group={g} act={act} />)
        )}

        <form
          className="bg-surface-1 border border-surface-3 p-5"
          onSubmit={(e) => {
            e.preventDefault()
            act('/api/admin/photographer', 'PUT', { name: photographer }, 'Name gespeichert')
          }}
        >
          <label htmlFor="photographer" className="text-text-muted text-xs uppercase tracking-widest">Name am Foto, wenn kein anderer gesetzt ist</label>
          <div className="flex gap-3 mt-2">
            <input id="photographer" className={input + ' flex-1'} value={photographer} maxLength={80} onChange={(e) => setPhotographer(e.target.value)} />
            <button className="btn-secondary text-xs py-1.5 px-4" disabled={!photographer.trim()}>Speichern</button>
          </div>
        </form>
      </main>
    </div>
  )
}

function GroupCard({ group, act }: { group: Group; act: (url: string, method: string, body?: unknown, done?: string) => Promise<{ added?: number; invalid?: string[]; missing?: number } | null> }) {
  const [emails, setEmails] = useState('')
  const [name, setName] = useState(group.name)
  const [note, setNote] = useState<string | null>(null)
  const url = `/api/admin/groups/${group.id}`
  const link = group.invite_token ? `${window.location.origin}/beitreten?t=${group.invite_token}` : null

  const add = async () => {
    const r = await act(`${url}/members`, 'POST', { emails })
    if (!r) return
    setEmails((r.invalid || []).join('\n'))
    setNote(`${r.added} neu eingetragen${r.invalid?.length ? `, nicht erkannt: ${r.invalid.join(', ')}` : ''}`)
  }

  return (
    <section className="bg-surface-1 border border-surface-3 p-5 space-y-4">
      <div className="flex items-center gap-3">
        <input className={input + ' flex-1 font-medium'} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Name der Gruppe" />
        {name.trim() && name.trim() !== group.name && (
          <button className="btn-primary text-xs py-1.5 px-4" onClick={() => act(url, 'PATCH', { name })}>Umbenennen</button>
        )}
        <button
          className="text-text-muted text-xs hover:text-red-400"
          onClick={() => confirm(`Gruppe «${group.name}» löschen? Was nur für sie frei war, siehst danach nur noch du.`) && act(url, 'DELETE')}
        >
          Löschen
        </button>
      </div>

      <div>
        <p className="text-text-muted text-xs uppercase tracking-widest mb-2">Mitglieder ({group.members.length})</p>
        {group.members.map((m) => (
          <div key={m.email} className="flex items-center gap-3 py-1 text-sm">
            <span className="text-text-primary flex-1 truncate">{m.email}</span>
            <span className="text-text-muted text-xs">
              {m.via === 'link' ? 'über den Link beigetreten' : 'eingetragen'} am {new Date(m.created_at).toLocaleDateString('de-CH')}
              {m.last_login ? '' : ' · noch nie angemeldet'}
            </span>
            <button className="text-text-muted text-xs hover:text-red-400" onClick={() => act(`${url}/members`, 'DELETE', { email: m.email })}>Entfernen</button>
          </div>
        ))}
        <div className="flex gap-3 mt-2 items-start">
          <textarea rows={2} className={input + ' flex-1'} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="E-Mail-Adressen, mit Komma oder Zeilenumbruch getrennt" aria-label="Adressen hinzufügen" />
          <button className="btn-secondary text-xs py-1.5 px-4 disabled:opacity-50" disabled={!emails.trim()} onClick={add}>Eintragen</button>
        </div>
        {note && <p className="text-text-secondary text-xs mt-1">{note}</p>}
      </div>

      <label className="flex items-start gap-2 text-sm text-text-primary cursor-pointer">
        <input
          type="checkbox"
          className="mt-1"
          checked={!!group.is_default}
          onChange={async (e) => {
            const on = e.target.checked
            if (on && !confirm(`«${group.name}» in alle Alben eintragen, auch in die bestehenden, und dort beitragen lassen?`)) return
            const r = await act(url, 'PATCH', { is_default: on })
            if (r && on) setNote(r.missing ? `Eingetragen. In ${r.missing} Alben geht das Beitragen noch nicht, das wird alle 10 Minuten neu versucht.` : 'In allen Alben eingetragen')
          }}
        />
        <span>
          Standard in jedem Album, darf beitragen
          <span className="block text-text-muted text-xs">Gilt für alle bestehenden und neuen Alben. In einem einzelnen Album kannst du die Gruppe trotzdem abwählen. Zu sehen ist ein Album erst, wenn es auf «Sichtbar» steht.</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm text-text-primary cursor-pointer">
        <input type="checkbox" className="mt-1" checked={!!group.can_download} onChange={(e) => act(url, 'PATCH', { can_download: e.target.checked })} />
        <span>
          Mitglieder dürfen Fotos und Videos herunterladen
          <span className="block text-text-muted text-xs">Fotos in voller Grösse, Videos in höchstens 1080p, ohne Standort und Kameradaten. Gilt für alles, was für diese Gruppe freigegeben ist, auch für Beiträge anderer.</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm text-text-primary cursor-pointer">
        <input type="checkbox" className="mt-1" checked={!!group.can_people} onChange={(e) => act(url, 'PATCH', { can_people: e.target.checked })} />
        <span>
          Mitglieder dürfen nach Personen suchen
          <span className="block text-text-muted text-xs">Sie sehen dann in der Suche die Namen, die du in Immich vergeben hast. Gilt nur für Fotos, die für diese Gruppe freigegeben sind.</span>
        </span>
      </label>

      <div>
        <p className="text-text-muted text-xs uppercase tracking-widest mb-2">Einladungslink</p>
        {link ? (
          <div className="flex flex-wrap items-center gap-3">
            <input readOnly className={input + ' flex-1 text-xs'} value={link} onFocus={(e) => e.target.select()} aria-label="Einladungslink" />
            <button className="btn-secondary text-xs py-1.5 px-4" onClick={() => navigator.clipboard.writeText(link).then(() => setNote('Link kopiert'), () => setNote('Kopieren ging nicht, bitte von Hand markieren'))}>Kopieren</button>
            <button className="text-text-muted text-xs hover:text-accent" onClick={() => confirm('Neuen Link erzeugen? Der bisherige gilt dann nicht mehr.') && act(url, 'PATCH', { invite: 'new' })}>Erneuern</button>
            <button className="text-text-muted text-xs hover:text-red-400" onClick={() => act(url, 'PATCH', { invite: 'off' })}>Sperren</button>
          </div>
        ) : (
          <button className="btn-secondary text-xs py-1.5 px-4" onClick={() => act(url, 'PATCH', { invite: 'new' })}>Link erzeugen</button>
        )}
        <p className="text-text-muted text-xs mt-2">Wer den Link hat und sich anmeldet, gehört zur Gruppe. Gesperrte Links lassen niemanden mehr herein; bisherige Mitglieder bleiben.</p>
      </div>
    </section>
  )
}
