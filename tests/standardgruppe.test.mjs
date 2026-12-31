import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, uuid } from './helpers.mjs'

const albums = [1, 2].map((n) => ({ id: uuid(900 + n), name: `photos_${n}`, cover: uuid(n), assets: [uuid(n)] }))
let app, admin, rea, other, one, two
const rows = () => app.db.prepare('SELECT album_id AS a, group_id AS g, can_contribute AS c FROM album_groups WHERE group_id IN (?, ?) ORDER BY album_id, group_id').all(rea, other).map((r) => [r.a, r.g, r.c])

before(async () => {
  app = await startApp(albums)
  admin = await app.admin()
  await admin.req('/api/admin/sync', 'POST')
  ;[one, two] = app.db.prepare('SELECT id FROM albums ORDER BY title').all().map((a) => a.id)
  rea = (await admin.req('/api/admin/groups', 'POST', { name: 'Rea' })).data.id
  other = (await admin.req('/api/admin/groups', 'POST', { name: 'Andere' })).data.id
  await admin.req(`/api/admin/groups/${rea}/members`, 'POST', { emails: 'mitglied@example.com' })
  await admin.req(`/api/admin/albums/${one}`, 'PATCH', { title_de: 'Eins', is_visible: true })
})
after(() => app?.stop())

test('die Standardgruppe kommt in jedes bestehende Album und darf beitragen, nur sie', async () => {
  await admin.req(`/api/admin/albums/${one}/groups`, 'PUT', { groupIds: [other] })
  assert.deepEqual((await admin.req(`/api/admin/groups/${rea}`, 'PATCH', { is_default: true })).data, { ok: true, missing: 0 })
  assert.deepEqual(rows(), [[one, rea, 1], [one, other, 0], [two, rea, 1]])
  assert.ok(albums.every((a) => app.immich.shared.has(a.id)))
  // Ausgeschaltete Alben bleiben auch für sie zu
  const member = await app.login('mitglied@example.com')
  assert.deepEqual((await member.req('/api/albums')).data.map((a) => a.id), [one])
})

test('abgewählt bleibt abgewählt, ein neues Album kommt dazu', async () => {
  await admin.req(`/api/admin/albums/${one}/groups`, 'PUT', { groupIds: [other] })
  albums.push({ id: uuid(903), name: 'photos_3', cover: uuid(3), assets: [uuid(3)] })
  await app.tick()
  const three = app.db.prepare("SELECT id FROM albums WHERE title = 'photos_3'").get().id
  assert.deepEqual(rows(), [[one, other, 0], [two, rea, 1], [three, rea, 1]])
})

test('teilt Immich ein Album nicht, sieht sie es trotzdem und der nächste Abgleich holt das Beitragen nach', async () => {
  app.immich.failShare = true
  albums.push({ id: uuid(904), name: 'photos_4', cover: uuid(4), assets: [uuid(4)] })
  await app.tick()
  const four = app.db.prepare("SELECT id FROM albums WHERE title = 'photos_4'").get().id
  assert.deepEqual(rows().at(-1), [four, rea, 0])
  app.immich.failShare = false
  await app.tick()
  assert.deepEqual(rows().at(-1), [four, rea, 1])
})

test('ausgeschaltet: bestehende Alben bleiben, neue kommen ohne sie', async () => {
  const before = rows()
  await admin.req(`/api/admin/groups/${rea}`, 'PATCH', { is_default: false })
  albums.push({ id: uuid(905), name: 'photos_5', cover: uuid(5), assets: [uuid(5)] })
  await app.tick()
  assert.deepEqual(rows(), before)
})
