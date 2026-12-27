export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { choices, contributionsOf, removeContribution, setVisibility } from '@/lib/contributions'
import { getDb } from '@/lib/db'
import { getUser } from '@/lib/users'

/** Eigener Beitrag der angemeldeten Person, sonst null (auch wenn es das Bild gibt). */
async function own(assetId: string) {
  const user = await getUser()
  const photo = user && contributionsOf(user.id).find((c) => c.id === assetId)
  return user && photo ? { user, photo } : null
}

/** Ändert, wer das eigene Bild sieht (`groups`, leer = nur die Person selbst). */
export async function PATCH(request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  const mine = await own(assetId)
  if (!mine) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const groups: unknown = (await request.json().catch(() => ({}))).groups
  const albums = getDb().prepare('SELECT album_id FROM album_assets WHERE asset_id = ?').all(assetId) as { album_id: number }[]
  // Was schon gesetzt ist, darf bleiben, auch wenn es heute nicht mehr zur Wahl stünde
  const allowed = new Set([...mine.photo.groups, ...albums.flatMap((a) => choices(mine.user.email, a.album_id).map((c) => c.id))])
  if (!Array.isArray(groups) || !groups.every((g) => allowed.has(g))) return NextResponse.json({ error: 'visibility_invalid' }, { status: 400 })
  setVisibility(assetId, Array.from(new Set(groups)))
  return NextResponse.json({ ok: true })
}

export async function DELETE(_request: NextRequest, props: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await props.params
  if (!(await own(assetId))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    await removeContribution(assetId)
  } catch (err) {
    console.error('[beitrag] Löschen fehlgeschlagen:', err)
    return NextResponse.json({ error: 'immich' }, { status: 502 })
  }
  return NextResponse.json({ ok: true })
}
