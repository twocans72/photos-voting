import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { Client, startApp, uuid } from './helpers.mjs'

// Svalbard: das Beispiel aus dem Plan. Titelbild ist das Bild, das am wenigsten Leute sehen dürfen.
const [BEAR, GLACIER, CREW, BLURRY] = [1, 2, 3, 4].map(uuid)
const [ICE1, ICE2] = [11, 12].map(uuid)
const HIDDEN = uuid(21)
const albums = [
  { id: uuid(901), name: 'photos_svalbard', cover: BLURRY, assets: [BEAR, GLACIER, CREW, BLURRY] },
  { id: uuid(902), name: 'photos_island', cover: ICE1, assets: [ICE1, ICE2] },
  { id: uuid(903), name: 'privat', cover: HIDDEN, assets: [HIDDEN] },
]

let app, admin, anon, family, traveller, stranger
let svalbard, island, pub, fam, trav
const id = (name) => app.db.prepare('SELECT id FROM albums WHERE title = ?').get(name).id
const ids = async (c, album) => {
  const r = await c.req(`/api/albums/${album}/assets`)
  return r.status === 200 ? r.data.map((p) => p.id).sort() : r.status
}
const sees = async (c, asset) => (await c.req(`/api/proxy/thumbnail/${asset}?size=preview`)).status === 200

before(async () => {
  app = await startApp(albums)
  admin = await app.admin()
  await admin.req('/api/admin/sync', 'POST')
  svalbard = id('photos_svalbard')
  island = id('photos_island')
  for (const [a, title_de] of [[svalbard, 'Svalbard'], [island, 'Island']]) {
    assert.equal((await admin.req(`/api/admin/albums/${a}`, 'PATCH', { title_de, is_visible: true })).status, 200)
  }
  pub = app.db.prepare('SELECT id FROM groups WHERE is_public = 1').get().id
  fam = (await admin.req('/api/admin/groups', 'POST', { name: 'Familie' })).data.id
  trav = (await admin.req('/api/admin/groups', 'POST', { name: 'Mitreisende' })).data.id
  await admin.req(`/api/admin/groups/${fam}/members`, 'POST', { emails: 'Tante <Familie@Example.com>' })
  await admin.req(`/api/admin/groups/${trav}/members`, 'POST', { emails: 'reise@example.com' })
  anon = new Client(app.base)
  family = await app.login('familie@example.com')
  traveller = await app.login('reise@example.com')
  stranger = await app.login('fremd@example.com')
})
after(() => {
  if (process.env.SHOW_LOG) console.log(app?.log())
  return app?.stop()
})

test('ein sichtbar geschaltetes Album ohne Gruppe sieht nur der Admin', async () => {
  for (const c of [anon, family, stranger]) {
    assert.deepEqual((await c.req('/api/albums')).data, [])
    assert.equal(await ids(c, svalbard), 404)
    assert.equal(await sees(c, BEAR), false)
  }
  assert.equal((await admin.req('/api/albums')).data.length, 2)
})

test('Gruppen am Album und Ausnahmen am Bild ergeben die Tabelle aus dem Plan', async () => {
  await admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds: [fam, trav] })
  await admin.req(`/api/admin/albums/${island}/groups`, 'PUT', { groupIds: [pub] })
  await admin.req('/api/admin/photos', 'POST', { assetIds: [GLACIER], groups: [pub, fam, trav] })
  await admin.req('/api/admin/photos', 'POST', { assetIds: [CREW], groups: [trav] })
  await admin.req('/api/admin/photos', 'POST', { assetIds: [BLURRY], groups: [] })

  const expected = [
    [anon, [GLACIER]],
    [stranger, [GLACIER]],
    [family, [BEAR, GLACIER]],
    [traveller, [BEAR, GLACIER, CREW]],
    [admin, [BEAR, GLACIER, CREW, BLURRY]],
  ]
  for (const [c, list] of expected) {
    assert.deepEqual(await ids(c, svalbard), list)
    for (const a of [BEAR, GLACIER, CREW, BLURRY]) assert.equal(await sees(c, a), list.includes(a))
    const row = (await c.req('/api/albums')).data.find((a) => a.id === svalbard)
    assert.equal(row.asset_count, list.length)
    assert.ok(list.includes(row.cover_asset_id), 'Titelbild ist erlaubt')
    assert.equal((await c.req(`/api/albums/${svalbard}/ratings`)).data.album.asset_count, list.length)
  }
})

test('nicht sichtbare Alben, kaputte IDs und das Original gibt es nicht', async () => {
  assert.equal(await sees(family, HIDDEN), false)
  assert.equal(await sees(admin, HIDDEN), true)
  for (const p of ['/api/proxy/thumbnail/..%2F..%2Falbums', '/api/proxy/thumbnail/x', `/api/proxy/original/${GLACIER}`]) assert.equal((await admin.req(p)).status, 404)
  const r = await anon.req(`/api/proxy/thumbnail/${GLACIER}`)
  assert.match(r.headers.get('cache-control'), /private/)
})

// Die Prüfung ist asynchron: Ein vergessenes await liesse jeden herein, darum jede Route und jede Methode.
test('ohne Anmeldung ist jede Admin-Schnittstelle zu', async () => {
  const root = path.resolve(import.meta.dirname, '../src/app/api/admin')
  const open = { '/login': ['POST'], '/logout': ['POST'] }
  let checked = 0
  for (const file of fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('route.ts'))) {
    const route = '/' + path.dirname(file).split(path.sep).join('/')
    const methods = [...fs.readFileSync(path.join(root, file), 'utf8').matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1])
    for (const method of methods.filter((m) => !open[route]?.includes(m))) {
      const url = '/api/admin' + route.replace(/\[\w+\]/g, '1')
      for (const c of [anon, traveller]) assert.equal((await c.req(url, method, method === 'GET' ? undefined : {})).status, 401, `${method} ${url}`)
      checked++
    }
  }
  assert.ok(checked >= 15, `nur ${checked} geprüft`)
})

test('der Bildoptimierer von Next holt keine fremden Adressen', async () => {
  let asked = 0
  const other = http.createServer((_req, res) => {
    asked++
    res.setHeader('content-type', 'image/png')
    res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  })
  await new Promise((r) => other.listen(0, '127.0.0.1', r))
  const url = encodeURIComponent(`http://127.0.0.1:${other.address().port}/a.png`)
  assert.equal((await anon.req(`/_next/image?url=${url}&w=64&q=75`)).status, 404)
  assert.equal(asked, 0)
  other.close()
})

test('Stimmen, Favoriten und Zahlen verraten nichts über verborgene Bilder', async () => {
  const rate = (c, assetId) => c.req(`/api/albums/${svalbard}/ratings`, 'POST', { assetId, value: 4 })
  assert.equal((await rate(traveller, CREW)).status, 200)
  assert.equal((await rate(family, CREW)).status, 400)
  assert.equal((await rate(anon, BEAR)).status, 400)
  const fav = (c, assetId, on = true) => c.req('/api/favorites', 'POST', { albumId: svalbard, assetId, on })
  assert.equal((await fav(family, CREW)).status, 400)
  assert.equal((await fav(traveller, CREW)).status, 200)

  const seen = (await family.req(`/api/albums/${svalbard}/ratings`)).data
  assert.equal(seen.total, 0)
  assert.deepEqual(seen.all, {})
  assert.equal((await family.req('/api/albums')).data.find((a) => a.id === svalbard).rating_count, 0)
  assert.equal((await traveller.req('/api/albums')).data.find((a) => a.id === svalbard).rating_count, 1)

  // Später verborgen: verschwindet auch aus den Favoriten, lässt sich aber noch entfernen
  await admin.req('/api/admin/photos', 'POST', { assetIds: [CREW], groups: [] })
  assert.deepEqual((await traveller.req('/api/favorites')).data, [])
  const mine = (await traveller.req(`/api/albums/${svalbard}/ratings`)).data
  assert.deepEqual([mine.mine, mine.favs], [{}, []])
  assert.equal((await fav(traveller, CREW, false)).status, 200)
  await admin.req('/api/admin/photos', 'POST', { assetIds: [CREW], groups: [trav] })
})

test('eine Ausnahme gilt in jedem Album, in dem das Bild liegt', async () => {
  app.db.prepare('INSERT INTO album_assets (album_id, asset_id, first_seen, notified) VALUES (?, ?, 0, 1)').run(island, BLURRY)
  assert.equal(await sees(anon, BLURRY), false)
  assert.equal((await anon.req('/api/albums')).data.find((a) => a.id === island).asset_count, 2)
  app.db.prepare('DELETE FROM album_assets WHERE album_id = ? AND asset_id = ?').run(island, BLURRY)
})

test('«Ansehen als» zeigt genau die Sicht der Gruppe und ist dem Admin vorbehalten', async () => {
  assert.equal((await family.req('/api/admin/view-as', 'POST', { groupId: trav })).status, 401)
  assert.equal((await family.req('/api/auth/me')).data.admin, undefined)
  // Ein selbst gesetztes Cookie bringt ohne Admin-Anmeldung nichts
  family.cookies.view_as = String(trav)
  assert.deepEqual(await ids(family, svalbard), [BEAR, GLACIER])
  delete family.cookies.view_as

  await admin.req('/api/admin/view-as', 'POST', { groupId: fam })
  assert.deepEqual(await ids(admin, svalbard), [BEAR, GLACIER])
  await admin.req('/api/admin/view-as', 'POST', { groupId: pub })
  assert.deepEqual(await ids(admin, svalbard), [GLACIER])
  await admin.req('/api/admin/view-as', 'POST', { groupId: null })
  assert.equal((await ids(admin, svalbard)).length, 4)
})

test('Einladungslink: beitreten, sperren, Gruppe verlassen', async () => {
  await admin.req(`/api/admin/groups/${trav}`, 'PATCH', { invite: 'new' })
  const token = app.db.prepare('SELECT invite_token FROM groups WHERE id = ?').get(trav).invite_token
  assert.equal((await anon.req('/api/groups/join', 'POST', { token })).status, 401)
  assert.equal((await stranger.req('/api/groups/join', 'POST', { token })).data.group, 'Mitreisende')
  assert.deepEqual(await ids(stranger, svalbard), [BEAR, GLACIER, CREW])

  await admin.req(`/api/admin/groups/${trav}`, 'PATCH', { invite: 'off' })
  assert.equal((await family.req('/api/groups/join', 'POST', { token })).status, 404)
  await admin.req(`/api/admin/groups/${trav}/members`, 'DELETE', { email: 'fremd@example.com' })
  assert.deepEqual(await ids(stranger, svalbard), [GLACIER])
})

test('Admin-Endpunkte sind ohne Anmeldung zu, «Öffentlich» ist nicht änderbar', async () => {
  for (const [p, m] of [['/api/admin/groups', 'GET'], ['/api/admin/groups', 'POST'], [`/api/admin/groups/${fam}`, 'PATCH'], [`/api/admin/groups/${fam}`, 'DELETE'], [`/api/admin/groups/${fam}/members`, 'POST'], [`/api/admin/groups/${fam}/members`, 'DELETE'], [`/api/admin/albums/${svalbard}/groups`, 'GET'], [`/api/admin/albums/${svalbard}/groups`, 'PUT'], [`/api/admin/albums/${svalbard}/photos`, 'GET'], ['/api/admin/photos', 'POST'], ['/api/admin/photographer', 'PUT']]) {
    assert.equal((await family.req(p, m, m === 'GET' ? undefined : {})).status, 401, `${m} ${p}`)
  }
  assert.equal((await admin.req(`/api/admin/groups/${pub}`, 'DELETE')).status, 404)
  assert.equal((await admin.req('/api/admin/photos', 'POST', { assetIds: [BEAR], groups: [9999] })).status, 400)
})

test('jedes Foto trägt einen Namen, Koordinaten gehen nie hinaus', async () => {
  await admin.req('/api/admin/photos', 'POST', { assetIds: [CREW], credit: 'Anna' })
  const r = await traveller.req(`/api/albums/${svalbard}/assets`)
  assert.deepEqual(Object.fromEntries(r.data.map((p) => [p.id, p.by])), { [BEAR]: 'Renzo', [GLACIER]: 'Renzo', [CREW]: 'Anna' })
  assert.doesNotMatch(JSON.stringify(r.data), /78\.2|latitude/)
})

test('die Sammelmail zeigt jedem Konto nur sein Neues, mit gültigem Bildlink', async () => {
  const calm = () => {
    app.db.prepare('UPDATE albums SET visible_at = 1').run()
    app.db.prepare('UPDATE album_assets SET first_seen = 1 WHERE notified = 0').run()
    app.db.prepare("DELETE FROM settings WHERE key = 'last_digest_at'").run()
  }
  calm()
  let from = app.mails.length
  assert.equal((await app.tick()).digest, 'sent-3')
  const first = Object.fromEntries(app.mails.slice(from).map((m) => [m.to, m.raw]))
  assert.match(first['familie@example.com'], /Neues Album mit 2 Fotos/)
  assert.match(first['reise@example.com'], /Neues Album mit 3 Fotos/)
  assert.match(first['fremd@example.com'], /Neues Album mit 1 Foto\b/)
  for (const raw of Object.values(first)) assert.ok(!raw.includes(BLURRY))

  // Das Titelbild lädt ohne Anmeldung, aber nur mit unveränderter Signatur
  const link = first['familie@example.com'].match(new RegExp(`/api/proxy/thumbnail/${BEAR}\\?size=preview&amp;e=\\d+&amp;s=[a-f0-9]{64}`))[0].replaceAll('&amp;', '&')
  assert.equal((await anon.req(link)).status, 200)
  assert.equal((await anon.req(link.replace(BEAR, CREW))).status, 404)
  assert.equal((await anon.req(link.replace(/e=\d/, 'e=9'))).status, 404)

  // Ein neues Bild, das nur Mitreisende sehen, meldet sich nur bei ihnen
  const NEW = uuid(5)
  albums[0].assets.push(NEW)
  await admin.req(`/api/admin/albums/${svalbard}/photos`)
  await admin.req('/api/admin/photos', 'POST', { assetIds: [NEW], groups: [trav] })
  calm()
  from = app.mails.length
  assert.equal((await app.tick()).digest, 'sent-1')
  assert.deepEqual(app.mails.slice(from).map((m) => m.to), ['reise@example.com'])
  assert.equal((await app.tick()).digest, 'nothing-new')
})

test('neue Bilder ohne Ausnahme sind sofort für die Gruppen des Albums da', async () => {
  const NEW = uuid(6)
  albums[0].assets.push(NEW)
  assert.ok((await ids(family, svalbard)).includes(NEW))
  assert.ok(!(await ids(anon, svalbard)).includes(NEW))
})

test('Abweichungen am Bild: zusätzlich sichtbar, nicht sichtbar, sonst folgt es dem Album', async () => {
  const post = (body) => admin.req('/api/admin/photos', 'POST', { assetIds: [BEAR], ...body })
  const change = async (change, group) => assert.equal((await post({ change, group })).status, 200)
  const album = (groupIds) => admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds })
  const check = async (expected, rights, text) => {
    const list = await Promise.all([anon, stranger, family, traveller].map((c) => sees(c, BEAR)))
    assert.deepEqual(list.map(Number).join(''), expected, text)
    const row = (await admin.req(`/api/admin/albums/${svalbard}/photos`)).data.photos.find((p) => p.id === BEAR)
    assert.deepEqual(row.rights, rights, text)
  }
  const delta = (groups, hidden) => ({ follows: true, groups, hidden })
  await post({ groups: null })
  await album([fam])
  await check('0010', null, 'Ausgangslage')
  await change('show', trav)
  await check('0011', delta([trav], []), 'zusätzlich')
  assert.ok(!(await ids(traveller, svalbard)).includes(uuid(6)), 'die übrigen Bilder bleiben ihnen verborgen')
  await change('hide', fam)
  await check('0001', delta([trav], [fam]), 'beides zusammen')
  assert.ok(!(await family.req('/api/search')).data.photos.some((p) => p.id === BEAR))
  assert.ok((await ids(family, svalbard)).includes(uuid(6)), 'die übrigen Bilder sehen sie weiterhin')
  await album([])
  await album([fam, trav])
  await change('unshow', trav)
  await check('0001', delta([], [fam]), 'folgt dem Album')
  await change('unhide', fam)
  await check('0011', null, 'ohne Abweichung wieder wie Album')

  await album([pub, fam])
  await change('hide', fam)
  await check('1111', delta([], [fam]), 'öffentlich sehen es alle')
  await change('hide', pub)
  await change('unhide', fam)
  await check('0010', delta([], [pub]), 'nur nicht öffentlich')
  await change('show', pub)
  await check('1111', delta([pub], []), 'dieselbe Gruppe steht nie auf beiden Seiten')

  // Feste Freigaben («Nur ich», Beiträge) bleiben fest und folgen dem Album nicht
  await post({ groups: [] })
  await check('0000', { follows: false, groups: [], hidden: [] })
  await change('show', trav)
  await change('unhide', fam)
  await check('0011', { follows: false, groups: [fam, trav], hidden: [] })
  await change('hide', trav)
  await check('0010', { follows: false, groups: [fam], hidden: [] })
  await post({ groups: null })

  for (const body of [{ change: 'show' }, { change: 'show', group: 999 }, { change: 'weg', group: fam }]) assert.equal((await post(body)).status, 400)
  await album([fam, trav])
  await check('0011', null)
})

test('eine gelöschte Gruppe macht nichts öffentlich', async () => {
  await admin.req(`/api/admin/groups/${trav}`, 'DELETE')
  assert.ok(!(await ids(family, svalbard)).includes(CREW))
  assert.equal(await sees(anon, CREW), false)
  assert.equal(await sees(traveller, CREW), false)
})

test('Konto löschen nimmt auch die Gruppenzugehörigkeit mit', async () => {
  await family.req('/api/account', 'DELETE')
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM group_members WHERE email = 'familie@example.com'").get().n, 0)
})

test('Umstellung: sichtbare Alben werden öffentlich, andere nicht, und nur einmal', async () => {
  for (const t of ['asset_credits', 'asset_groups', 'asset_hidden', 'asset_access', 'album_groups', 'group_members', 'groups']) app.db.exec(`DROP TABLE ${t}`)
  app.db.exec("DELETE FROM settings WHERE key IN ('groups_v1', 'photographer')")
  app.migrate()
  const rows = () => app.db.prepare('SELECT album_id FROM album_groups ORDER BY album_id').all().map((r) => r.album_id)
  assert.deepEqual(rows(), [svalbard, island].sort((a, b) => a - b))
  app.db.prepare('DELETE FROM album_groups WHERE album_id = ?').run(svalbard)
  app.migrate()
  assert.deepEqual(rows(), [island])
})
