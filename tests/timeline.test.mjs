import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { JPG } from './bilder.mjs'
import { Client, startApp, uuid } from './helpers.mjs'

const [IN_ALBUM, LOOSE, FILM] = [1, 2, 3].map(uuid)
let app, admin, anon, member, pub, island
const post = (c, body) => c.req('/api/admin/timeline', 'POST', body)

before(async () => {
  app = await startApp([{ id: uuid(901), name: 'photos_island', cover: IN_ALBUM, assets: [IN_ALBUM] }])
  app.immich.timeline = {
    '2026-11-01': [
      { id: LOOSE, at: '2026-11-14T23:30:00.000', offset: 1, ratio: 0.75 },
      { id: IN_ALBUM, at: '2026-11-14T10:00:00.000Z' },
    ],
    '2019-02-01': [{ id: FILM, at: '2019-02-03T08:00:00.000', video: true }],
  }
  admin = await app.admin()
  await admin.req('/api/admin/sync', 'POST')
  const { id } = (island = app.db.prepare('SELECT id FROM albums').get())
  pub = app.db.prepare('SELECT id FROM groups WHERE is_public = 1').get().id
  await admin.req(`/api/admin/albums/${id}`, 'PATCH', { title_de: 'Island', is_visible: true })
  await admin.req(`/api/admin/albums/${id}/groups`, 'PUT', { groupIds: [pub] })
  anon = new Client(app.base)
  member = await app.login('jemand@example.com')
})
after(() => app?.stop())

test('der Admin sieht alle Monate und Bilder, auch ohne Album, mit dem Tag am Aufnahmeort', async () => {
  assert.deepEqual((await admin.req('/api/admin/timeline')).data, [{ month: '2026-11-01', count: 2 }, { month: '2019-02-01', count: 1 }])
  assert.deepEqual((await admin.req('/api/admin/timeline?month=2026-11-01')).data, [
    { id: LOOSE, ratio: 0.75, video: false, day: '2026-11-15', dl: true, albums: [] },
    { id: IN_ALBUM, ratio: 1.5, video: false, day: '2026-11-14', dl: true, albums: [island.id] },
  ])
  // Archiv, gesperrter Ordner und Papierkorb bleiben draussen
  assert.equal(app.immich.timelineQuery.visibility, 'timeline')
  assert.equal(app.immich.timelineQuery.isTrashed, 'false')
  assert.deepEqual((await admin.req(`/api/admin/timeline/${IN_ALBUM}`)).data.albums.map((a) => a.title), ['Island'])
  assert.deepEqual((await admin.req(`/api/admin/timeline/${LOOSE}`)).data.albums, [])
  assert.equal((await admin.file(`/api/proxy/thumbnail/${LOOSE}`)).status, 200)
})

test('Videos lassen sich stückweise abrufen', async () => {
  const whole = await admin.file(`/api/admin/video/${FILM}`)
  assert.equal(whole.data.toString(), '0123456789')
  const cookie = Object.entries(admin.cookies).map(([k, v]) => `${k}=${v}`).join('; ')
  const part = await fetch(`${app.base}/api/admin/video/${FILM}`, { headers: { cookie, range: 'bytes=2-4' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(await part.text(), '234')
})

test('alle anderen bekommen nichts, auch nicht der Admin, der als Gruppe schaut', async () => {
  const paths = ['/api/admin/timeline', '/api/admin/timeline?month=2026-11-01', `/api/admin/timeline/${LOOSE}`, `/api/admin/video/${FILM}`]
  for (const c of [anon, member]) {
    for (const p of paths) assert.equal((await c.req(p)).status, 401, p)
    for (const action of ['trash', 'restore', 'album', 'unalbum']) assert.equal((await post(c, { action, ids: [LOOSE], albumId: island.id })).status, 401)
    assert.equal((await c.file(`/api/proxy/thumbnail/${LOOSE}`)).status, 404)
  }
  await admin.req('/api/admin/view-as', 'POST', { groupId: pub })
  for (const p of paths) assert.equal((await admin.req(p)).status, 401, p)
  assert.equal((await post(admin, { action: 'trash', ids: [LOOSE] })).status, 401)
  assert.equal(app.immich.trash, undefined)
  await admin.req('/api/admin/view-as', 'POST', { groupId: null })
})

test('ungültiger Monat und Ausfall von Immich', async () => {
  for (const m of ['', '2026-11', '2026-11-01&visibility=locked', '../x']) assert.equal((await admin.req(`/api/admin/timeline?month=${encodeURIComponent(m)}`)).status, 400, m)
  app.immich.failTimeline = true
  assert.equal((await admin.req('/api/admin/timeline')).status, 502)
  app.immich.failTimeline = false
})

test('der Admin lädt auch Bilder ohne Album herunter, sonst niemand', async () => {
  app.immich.originals.set(LOOSE, JPG)
  const r = await admin.file(`/api/download/${LOOSE}`)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/jpeg')
  for (const c of [anon, member]) for (const id of [LOOSE, IN_ALBUM]) assert.equal((await c.file(`/api/download/${id}`)).status, 404)
  assert.equal((await admin.file('/api/download/..%2Fusers')).status, 404)
})

test('Videos ohne Album lassen sich nicht herunterladen', async () => {
  const get = async (month) => (await admin.req(`/api/admin/timeline?month=${month}`)).data
  assert.equal((await get('2019-02-01')).find((p) => p.id === FILM).dl, false)
  assert.ok((await get('2026-11-01')).filter((p) => !p.video).every((p) => p.dl))
})

test('Löschen heisst Papierkorb, nie endgültig, und lässt sich rückgängig machen', async () => {
  assert.equal((await post(admin, { action: 'trash', ids: [LOOSE, FILM] })).status, 200)
  assert.deepEqual(app.immich.trash, { ids: [LOOSE, FILM], force: false })
  assert.equal((await post(admin, { action: 'restore', ids: [LOOSE] })).status, 200)
  assert.deepEqual(app.immich.restored, [LOOSE])
  // Der Leseschlüssel ändert nie etwas
  assert.deepEqual(app.immich.log.filter((l) => l.startsWith('test ') && /DELETE|trash/.test(l)), [])
  for (const body of [{}, { action: 'trash', ids: [] }, { action: 'trash', ids: ['../x'] }, { action: 'delete', ids: [LOOSE] }]) assert.equal((await post(admin, body)).status, 400)
  app.immich.failTrash = true
  assert.deepEqual((await post(admin, { action: 'trash', ids: [LOOSE] })).data, { error: 'key_rights' })
  app.immich.failTrash = false
})

test('Zu Album hinzufügen: sofort im Album sichtbar, Doppelte werden gezählt', async () => {
  assert.equal((await anon.file(`/api/proxy/thumbnail/${LOOSE}`)).status, 404)
  assert.equal((await post(admin, { action: 'album', ids: [LOOSE], albumId: 99999 })).status, 404)
  assert.deepEqual((await post(admin, { action: 'album', ids: [LOOSE, IN_ALBUM], albumId: island.id })).data, { added: 1, already: 1 })
  assert.equal((await anon.file(`/api/proxy/thumbnail/${LOOSE}`)).status, 200)
})

test('Aus Album entfernen: weg aus dem Album, nicht aus Immich', async () => {
  const trashCalls = () => app.immich.log.filter((l) => l === 'edit DELETE /api/assets').length
  const before = trashCalls()
  assert.deepEqual((await post(admin, { action: 'unalbum', ids: [LOOSE, FILM], albumId: island.id })).data, { removed: 1, kept: 0 })
  assert.equal((await anon.file(`/api/proxy/thumbnail/${LOOSE}`)).status, 404)
  assert.equal((await anon.file(`/api/proxy/thumbnail/${IN_ALBUM}`)).status, 200)
  assert.deepEqual((await admin.req('/api/admin/timeline?month=2026-11-01')).data.map((p) => p.albums), [[], [island.id]])
  assert.equal(trashCalls(), before, 'nichts landet im Papierkorb')
  // Ein Beitrag bleibt im Album
  app.db.prepare('INSERT INTO contributions (asset_id, user_id, created_at) VALUES (?, NULL, 0)').run(IN_ALBUM)
  assert.deepEqual((await post(admin, { action: 'unalbum', ids: [IN_ALBUM], albumId: island.id })).data, { removed: 0, kept: 1 })
  app.db.prepare('DELETE FROM contributions WHERE asset_id = ?').run(IN_ALBUM)
  // Rückgängig: wieder da, aber keine Neuigkeit für die Sammelmail
  assert.deepEqual((await post(admin, { action: 'album', ids: [LOOSE], albumId: island.id, undo: true })).data, { added: 1, already: 0 })
  assert.equal(app.db.prepare('SELECT notified AS n FROM album_assets WHERE album_id = ? AND asset_id = ?').get(island.id, LOOSE).n, 1)
})

test('zehn falsche Passwörter sperren den Anschluss, die offene Anmeldung läuft weiter', async () => {
  const wrong = () => anon.req('/api/admin/login', 'POST', { username: 'admin', password: 'falsch' })
  for (let i = 0; i < 10; i++) assert.equal((await wrong()).status, 401)
  assert.equal((await wrong()).status, 429)
  assert.equal((await anon.req('/api/admin/login', 'POST', { username: 'admin', password: 'admin-test' })).status, 429)
  assert.equal((await admin.req('/api/admin/timeline')).status, 200)
})
