export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getAdminFromRequest } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { extendLotteries } from '@/lib/lottery'

export async function GET() {
  if (!(await getAdminFromRequest())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  extendLotteries()
  const db = getDb()
  const albums = db
    .prepare(
      `SELECT a.*,
        (SELECT COUNT(*) FROM ratings r WHERE r.album_id = a.id) AS vote_count,
        (SELECT COUNT(DISTINCT r.user_id) FROM ratings r WHERE r.album_id = a.id AND r.user_id IS NOT NULL) AS lottery_count
       FROM albums a ORDER BY a.updated_at DESC`
    )
    .all() as { id: number }[]
  const groups = db
    .prepare('SELECT ag.album_id, g.name FROM album_groups ag JOIN groups g ON g.id = ag.group_id ORDER BY g.is_public DESC, g.name COLLATE NOCASE')
    .all() as { album_id: number; name: string }[]
  return NextResponse.json(albums.map((a) => ({ ...a, groups: groups.filter((g) => g.album_id === a.id).map((g) => g.name) })))
}
