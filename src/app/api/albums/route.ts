export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { publicLottery } from '@/lib/lottery'
import { ALBUM_TEXT_SQL } from '@/lib/albumText'
import { albumSql, assetSql, countSql, coverSql, getViewer } from '@/lib/access'

const FRESH_DAYS = 14

/** Die Alben dieses Betrachters. Titelbild und Zahlen beruhen nur auf Bildern, die er sehen darf. */
export async function GET() {
  const viewer = await getViewer()
  const since = Date.now() - FRESH_DAYS * 24 * 60 * 60 * 1000
  const albums = getDb()
    .prepare(
      `SELECT a.id, ${ALBUM_TEXT_SQL}, ${countSql(viewer, 'a.id')} AS asset_count, ${countSql(viewer, 'a.id', true)} AS video_count, ${coverSql(viewer, 'a')} AS cover_asset_id, a.lottery_enabled, a.lottery_drawn, a.lottery_end,
        (SELECT COUNT(*) FROM ratings r WHERE r.album_id = a.id AND ${assetSql(viewer, 'r.asset_id', 'r.album_id')}) AS rating_count,
        (COALESCE(a.visible_at, 0) > ? OR EXISTS (SELECT 1 FROM album_assets aa WHERE aa.album_id = a.id AND aa.first_seen > ? AND ${assetSql(viewer, 'aa.asset_id', 'aa.album_id')})) AS is_fresh
       FROM albums a WHERE a.is_visible = 1 AND a.gone_at IS NULL AND ${albumSql(viewer, 'a.id')} ORDER BY a.sort_order ASC, a.created_at ASC`
    )
    .all(since, since) as { id: number; lottery_enabled: number; lottery_drawn: number; lottery_end: string | null }[]
  // Die Verlosung ist erst öffentlich, wenn genug Konten teilnehmen
  return NextResponse.json(albums.map(({ lottery_enabled, lottery_drawn, lottery_end, ...a }) => ({ ...a, lottery_public: !!publicLottery({ id: a.id, lottery_enabled, lottery_drawn, lottery_end }) })))
}
