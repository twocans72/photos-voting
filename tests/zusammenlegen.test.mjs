import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { Client, startApp, uuid } from './helpers.mjs'

const [a, b, small, fresh, test_, big, secret, own] = [1, 2, 3, 4, 5, 6, 7, 8].map(uuid)
// small ist der kleine Export derselben Aufnahme wie big; fresh fehlt im Ziel; own ist dort schon öffentlich
const albums = [
  { id: uuid(901), name: 'photos_reise', cover: b, assets: [a, b, small, fresh, test_] },
  { id: uuid(902), name: 'Reise unfiltered', cover: secret, assets: [a, b, big, secret, own] },
]
let app, admin, rea, visitor, from, into, run
const row = (sql, ...p) => app.db.prepare(sql).get(...p)
const seen = async (who, id) => (await who.req(`/api/albums/${id}/assets`)).data.map((p) => p.id).sort()

before(async () => {
  app = await startApp(albums)
  admin = await app.admin()
  visitor = new Client(app.base)
  await admin.req('/api/admin/sync', 'POST')
  from = row("SELECT id FROM albums WHERE title = 'photos_reise'").id
  into = row("SELECT id FROM albums WHERE title = 'Reise unfiltered'").id
  const pub = row('SELECT id FROM groups WHERE is_public = 1').id
  const g = (await admin.req('/api/admin/groups', 'POST', { name: 'Rea' })).data.id
  await admin.req(`/api/admin/groups/${g}/members`, 'POST', { emails: 'rea@example.com' })
  await admin.req(`/api/admin/albums/${from}`, 'PATCH', { title_de: 'Die Reise', title_en: 'The trip', description_de: 'Text', lottery_enabled: true, lottery_end: '2030-01-31', is_visible: true })
  await admin.req(`/api/admin/albums/${from}/groups`, 'PUT', { groupIds: [pub, g] })
  await admin.req(`/api/admin/albums/${into}`, 'PATCH', { title_de: 'Reise unfiltered', is_visible: true })
  await admin.req(`/api/admin/albums/${into}/groups`, 'PUT', { groupIds: [g] })
  await app.tick()
  app.db.prepare('UPDATE albums SET announced = 1, sort_order = 3 WHERE id = ?').run(from)
  await admin.req('/api/admin/photos', 'POST', { assetIds: [own], change: 'show', group: pub })
  rea = await app.login('rea@example.com')
  for (const id of [a, small, fresh]) assert.equal((await rea.req(`/api/albums/${from}/ratings`, 'POST', { assetId: id, value: 3 })).status, 200)
  assert.equal((await visitor.req(`/api/albums/${from}/ratings`, 'POST', { assetId: b, value: 4 })).status, 200)
  assert.equal((await rea.req('/api/favorites', 'POST', { albumId: from, assetId: a, on: true })).status, 200)
  run = (...args) => app.script('scripts/merge-album.js', [String(from), String(into), `--skip=${test_}`, `--replace=${small}:${big}`, ...args])
})
after(() => app?.stop())

test('ohne --apply ändert sich nichts', async () => {
  const r = await run()
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /öffentlich: 4, davon neu ins Album: 1, ersetzt: 1, ausgelassen: 1/)
  assert.equal(row('SELECT is_visible AS v FROM albums WHERE id = ?', from).v, 1)
  assert.ok(!albums[1].assets.includes(fresh))
})

test('scheitert Immich, bleibt die Datenbank, wie sie war', async () => {
  app.immich.failAdd = true
  const r = await run('--apply')
  app.immich.failAdd = false
  assert.equal(r.code, 1)
  assert.equal(row('SELECT is_visible AS v FROM albums WHERE id = ?', from).v, 1)
  assert.deepEqual(await seen(visitor, into), [own])
})

test('Texte, Stimmen, Favoriten und Verlosung gehen mit, öffentlich sind nur die bisherigen Bilder', async () => {
  const r = await run('--apply')
  assert.equal(r.code, 0, r.out)
  await app.tick()
  assert.deepEqual(await seen(visitor, into), [a, b, fresh, big, own].sort())
  assert.deepEqual(await seen(rea, into), [a, b, fresh, big, secret, own].sort())
  const album = row('SELECT * FROM albums WHERE id = ?', into)
  assert.deepEqual([album.title_de, album.title_en, album.description_de, album.sort_order, album.announced, album.lottery_enabled, album.lottery_end], ['Die Reise', 'The trip', 'Text', 3, 1, 1, '2030-01-31'])
  const mine = (await rea.req(`/api/albums/${into}/ratings`)).data
  assert.deepEqual(mine.mine, { [a]: 3, [big]: 3, [fresh]: 3 })
  assert.deepEqual(mine.favs, [a])
  assert.equal((await visitor.req(`/api/albums/${into}/ratings`)).data.mine[b], 4)
  assert.equal(row('SELECT COUNT(*) AS n FROM album_assets WHERE album_id = ? AND notified = 0', into).n, 0)
})

test('das alte Album ist zu, sein Link führt zum neuen, das Titelbild bleibt', async () => {
  const old = await visitor.req(`/api/albums/${from}/ratings`)
  assert.deepEqual([old.status, old.data.moved], [404, into])
  const list = (await visitor.req('/api/albums')).data
  assert.deepEqual(list.map((x) => x.id), [into])
  assert.ok(JSON.stringify(list[0]).includes(b) && !JSON.stringify(list[0]).includes(secret))
})
