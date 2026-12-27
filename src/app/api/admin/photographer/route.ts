export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { setSetting } from '@/lib/settings'

/** Standardname am Foto. */
export async function PUT(request: NextRequest) {
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const name = String((await request.json().catch(() => ({}))).name || '').trim().slice(0, 80)
  if (!name) return NextResponse.json({ error: 'Name fehlt' }, { status: 400 })
  setSetting('photographer', name)
  return NextResponse.json({ ok: true })
}
