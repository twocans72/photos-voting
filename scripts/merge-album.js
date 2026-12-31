// Legt ein Album in ein anderes: Texte, Stimmen, Favoriten, Verlosung und Platz in der
// Reihenfolge gehen ans Ziel, und die Bilder der Quelle sind dort für alle sichtbar.
// Die übrigen Bilder des Ziels bleiben, wie sie sind. Die Quelle wird ausgeschaltet,
// nicht gelöscht; ihr alter Link führt zum Ziel. In Immich kommen nur fehlende Bilder ins Ziel.
//
//   node scripts/merge-album.js <quelle> <ziel> [--skip=id,id] [--replace=alt:neu,alt:neu] [--apply]
//
// Ohne --apply zeigt es nur, was es täte. --skip lässt Bilder weg, --replace nimmt statt
// eines Bildes der Quelle eines, das schon im Ziel liegt (dieselbe Aufnahme, bessere Datei).
const Database = require('better-sqlite3')
const path = require('path')

const args = process.argv.slice(2)
const [from, into] = args.filter((a) => !a.startsWith('--')).map(Number)
const list = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1]?.split(',').filter(Boolean) || []
const apply = args.includes('--apply')
const skip = new Set(list('skip'))
const replace = new Map(list('replace').map((p) => p.split(':')))

function stop(message) {
  console.error('❌ ' + message)
  process.exit(1)
}

async function main() {
  const db = new Database(process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'voting.db'), { fileMustExist: true })
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 10000')
  const album = (id) => db.prepare('SELECT * FROM albums WHERE id = ? AND gone_at IS NULL').get(id)
  const a = album(from)
  const b = album(into)
  if (!a || !b || a.id === b.id) stop('Quelle oder Ziel unbekannt')
  const assets = (id) => db.prepare('SELECT asset_id FROM album_assets WHERE album_id = ?').all(id).map((r) => r.asset_id)
  const source = assets(from)
  const target = new Set(assets(into))
  for (const id of [...skip, ...replace.keys()]) if (!source.includes(id)) stop(`${id} liegt nicht in der Quelle`)
  for (const id of replace.values()) if (!target.has(id)) stop(`${id} liegt nicht im Ziel`)

  const open = source.filter((id) => !skip.has(id)).map((id) => replace.get(id) || id)
  const missing = open.filter((id) => !target.has(id))
  const n = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE album_id = ?`).get(from).n
  console.log(`${a.title} (${from}) → ${b.title} (${into})`)
  console.log(`  öffentlich: ${open.length}, davon neu ins Album: ${missing.length}, ersetzt: ${replace.size}, ausgelassen: ${skip.size}`)
  console.log(`  Stimmen: ${n('ratings')}, Favoriten: ${n('favorites')}, Verlosung: ${a.lottery_enabled ? 'ja' : 'nein'}`)
  if (!apply) return console.log('  Nur Vorschau. Mit --apply ausführen.')

  if (missing.length) {
    const res = await fetch(`${process.env.IMMICH_URL}/api/albums/${b.immich_id}/assets`, {
      method: 'PUT',
      headers: { 'x-api-key': process.env.IMMICH_EDIT_API_KEY || '', 'content-type': 'application/json' },
      body: JSON.stringify({ ids: missing }),
    })
    if (!res.ok) stop(`Immich antwortet mit ${res.status}, nichts geändert`)
    const bad = (await res.json()).filter((r) => !r.success && r.error !== 'duplicate')
    if (bad.length) stop(`Immich hat ${bad.length} Bilder nicht aufgenommen, in der Datenbank ist nichts geändert`)
  }

  db.transaction(() => {
    // notified = 1: Die Bilder waren schon öffentlich, dafür geht keine Mail raus
    const add = db.prepare(
      `INSERT INTO album_assets (album_id, asset_id, first_seen, notified) VALUES (?, ?, 0, 1)
       ON CONFLICT(album_id, asset_id) DO UPDATE SET notified = 1`
    )
    for (const id of missing) add.run(into, id)

    // «+ Öffentlich» am Bild; eine feste Freigabe bleibt fest und bekommt die Gruppe dazu
    const pub = db.prepare('SELECT id FROM groups WHERE is_public = 1').get().id
    const follow = db.prepare('INSERT OR IGNORE INTO asset_access (asset_id, updated_at, extra) VALUES (?, ?, 1)')
    const allow = db.prepare('INSERT OR IGNORE INTO asset_groups (asset_id, group_id) VALUES (?, ?)')
    for (const id of open) {
      follow.run(id, Date.now())
      allow.run(id, pub)
    }

    for (const table of ['ratings', 'favorites']) {
      const swap = db.prepare(`UPDATE OR IGNORE ${table} SET asset_id = ? WHERE asset_id = ? AND album_id = ?`)
      for (const [old, id] of replace) swap.run(id, old, from)
      db.prepare(`UPDATE ${table} SET album_id = ? WHERE album_id = ? AND asset_id IN (SELECT asset_id FROM album_assets WHERE album_id = ?)`).run(into, from, into)
    }
    for (const table of ['votes', 'lottery_participants']) db.prepare(`UPDATE OR IGNORE ${table} SET album_id = ? WHERE album_id = ?`).run(into, from)
    if (a.lottery_enabled && !b.lottery_enabled) {
      db.prepare('UPDATE albums SET lottery_enabled = 1, lottery_end = ?, lottery_drawn = ?, lottery_winner_id = ? WHERE id = ?').run(a.lottery_end, a.lottery_drawn, a.lottery_winner_id, into)
      db.prepare('UPDATE albums SET lottery_enabled = 0 WHERE id = ?').run(from)
    }

    for (const key of ['title_de', 'title_en', 'description_de', 'description_en']) if (a[key]) db.prepare(`UPDATE albums SET ${key} = ? WHERE id = ?`).run(a[key], into)
    const cover = replace.get(a.cover_asset_id) || a.cover_asset_id
    db.prepare('UPDATE albums SET sort_order = ?, cover_fallback = ? WHERE id = ?').run(a.sort_order, open.includes(cover) ? cover : null, into)
    if (a.is_visible) {
      db.prepare('UPDATE albums SET is_visible = 1, visible_at = COALESCE(visible_at, ?), announced = MAX(COALESCE(announced, 0), COALESCE(?, 0)) WHERE id = ?').run(Date.now(), a.announced, into)
    }
    db.prepare('UPDATE albums SET is_visible = 0 WHERE id = ?').run(from)
    db.prepare('UPDATE album_moved SET new_id = ? WHERE new_id = ?').run(into, from)
    db.prepare('INSERT INTO album_moved (old_id, new_id) VALUES (?, ?) ON CONFLICT(old_id) DO UPDATE SET new_id = excluded.new_id').run(from, into)
  })()
  console.log(`  ✅ Zusammengelegt. Noch an der Quelle: ${n('ratings')} Stimmen, ${n('favorites')} Favoriten.`)
  db.close()
}

main().catch((err) => stop(err.message))
