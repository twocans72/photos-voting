export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { removeContribution } from '@/lib/contributions'
import { getDb } from '@/lib/db'
import { validGroupIds } from '@/lib/groups'

/**
 * Rechte und Namen für mehrere Bilder auf einmal.
 * `groups`: null = wie Album, [] = nur der Admin, sonst genau diese Gruppen.
 * `add`: true = diese Gruppen zusätzlich zu dem, was schon gilt (Album oder Ausnahme).
 * `credit`: Name, von wem das Foto ist; null oder leer = Standardname.
 */
export async function POST(request: NextRequest) {
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  const ids: unknown = body.assetIds
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20000 || !ids.every((i) => typeof i === 'string')) return NextResponse.json({ error: 'Keine Bilder gewählt' }, { status: 400 })
  const groups = body.groups === undefined || body.groups === null ? null : validGroupIds(body.groups)
  if (body.groups !== undefined && body.groups !== null && !groups) return NextResponse.json({ error: 'Unbekannte Gruppe' }, { status: 400 })
  if (body.add && !groups?.length) return NextResponse.json({ error: 'Keine Gruppe gewählt' }, { status: 400 })

  const db = getDb()
  const known = db.prepare('SELECT 1 FROM album_assets WHERE asset_id = ?')
  if (!ids.every((id) => known.get(id))) return NextResponse.json({ error: 'Unbekanntes Bild' }, { status: 400 })

  db.transaction(() => {
    if (body.groups !== undefined) {
      const clear = db.prepare('DELETE FROM asset_access WHERE asset_id = ?') // nimmt asset_groups mit
      const mark = db.prepare('INSERT OR IGNORE INTO asset_access (asset_id, updated_at, extra) VALUES (?, ?, ?)')
      const allow = db.prepare('INSERT OR IGNORE INTO asset_groups (asset_id, group_id) VALUES (?, ?)')
      for (const id of ids) {
        if (!body.add) clear.run(id)
        if (!groups) continue
        mark.run(id, Date.now(), body.add ? 1 : 0) // eine bestehende Ausnahme bleibt, was sie ist
        for (const g of groups) allow.run(id, g)
      }
    }
    if (body.credit !== undefined) {
      const name = String(body.credit || '').trim().slice(0, 80)
      const set = db.prepare('INSERT INTO asset_credits (asset_id, name) VALUES (?, ?) ON CONFLICT(asset_id) DO UPDATE SET name = excluded.name')
      const unset = db.prepare('DELETE FROM asset_credits WHERE asset_id = ?')
      for (const id of ids) name ? set.run(id, name) : unset.run(id)
    }
  })()
  return NextResponse.json({ ok: true })
}

/** Löscht Beiträge. Eigene Bilder des Betreibers fasst die Website nie an. */
export async function DELETE(request: NextRequest) {
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const ids: unknown = (await request.json().catch(() => ({}))).assetIds
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 1000) return NextResponse.json({ error: 'Keine Bilder gewählt' }, { status: 400 })
  const known = getDb().prepare('SELECT 1 FROM contributions WHERE asset_id = ?')
  if (!ids.every((id) => typeof id === 'string' && known.get(id))) return NextResponse.json({ error: 'Löschen lassen sich hier nur Beiträge' }, { status: 400 })
  try {
    for (const id of ids) await removeContribution(id)
  } catch (err) {
    console.error('[admin] Beitrag konnte nicht gelöscht werden:', err)
    return NextResponse.json({ error: 'Immich hat nicht alle Bilder gelöscht' }, { status: 502 })
  }
  return NextResponse.json({ ok: true })
}
