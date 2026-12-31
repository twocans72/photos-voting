import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Client, startApp, uuid } from './helpers.mjs'
import { JPG } from './bilder.mjs'

// Braucht ffmpeg im Pfad, wie das Image
const PHOTO = uuid(1)
const GB = 1024 ** 3
const reise = { id: uuid(901), name: 'reise', cover: PHOTO, assets: [PHOTO] }
let app, admin, anna, bob, guest, album, trav, pub, serial = 0

const film = () => {
  const file = path.join(app.dir, 'film.mov')
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-metadata', 'location=+78.2200+015.6500/', '-metadata', `comment=${++serial}`, file])
  return fs.readFileSync(file)
}
const begin = (c, size, more = {}) => c.req(`/api/albums/${album}/videos`, 'POST', { name: 'Fahrt.MOV', size, date: 1780000000000, groups: [trav], ...more })
const put = async (c, id, offset, body) => {
  const r = await fetch(`${app.base}/api/video-uploads/${id}?offset=${offset}`, { method: 'PUT', headers: { cookie: Object.entries(c.cookies).map(([k, v]) => `${k}=${v}`).join('; ') }, body })
  return { status: r.status, data: await r.json() }
}
const info = async (c) => (await c.req(`/api/albums/${album}/contributions`)).data
const row = (id) => app.db.prepare('SELECT * FROM video_uploads WHERE id = ?').get(id)
const files = () => (fs.existsSync(path.join(app.dir, 'uploads')) ? fs.readdirSync(path.join(app.dir, 'uploads')) : [])
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.fail(`${what}\n${app.log()}`)
}
const whole = async (c, data, more) => {
  const { id } = (await begin(c, data.length, more)).data
  assert.deepEqual((await put(c, id, 0, data)).data, { received: data.length, complete: true })
  return id
}

before(async () => {
  app = await startApp([reise])
  admin = await app.admin()
  await admin.req('/api/admin/sync', 'POST')
  album = app.db.prepare('SELECT id FROM albums').get().id
  await admin.req(`/api/admin/albums/${album}`, 'PATCH', { title_de: 'Reise', is_visible: true })
  pub = app.db.prepare('SELECT id FROM groups WHERE is_public = 1').get().id
  trav = (await admin.req('/api/admin/groups', 'POST', { name: 'Mitreisende' })).data.id
  await admin.req(`/api/admin/groups/${trav}`, 'PATCH', { can_download: true })
  await admin.req(`/api/admin/groups/${trav}/members`, 'POST', { emails: 'anna@example.com, bob@example.com' })
  await admin.req(`/api/admin/albums/${album}/groups`, 'PUT', { groupIds: [pub, trav], contributeIds: [trav] })
  await app.tick()
  anna = await app.login('anna@example.com')
  bob = await app.login('bob@example.com')
  guest = new Client(app.base)
  await anna.req('/api/account', 'PATCH', { name: 'Anna' })
  await bob.req('/api/account', 'PATCH', { name: 'Bob' })
})
after(() => app?.stop())

test('Rechte und Grenzen vor dem ersten Stück', async () => {
  assert.equal((await begin(guest, 100)).status, 401)
  const stranger = await app.login('fremd@example.com')
  assert.equal((await begin(stranger, 100)).status, 403)
  assert.equal((await begin(anna, 2 * GB + 1)).status, 413)
  for (const size of [0, -1, 1.5, '100', undefined]) assert.equal((await begin(anna, size)).status, 400)
  assert.equal((await begin(anna, 100, { groups: undefined })).data.error, 'visibility_missing')
  assert.equal((await begin(anna, 100, { groups: [9999] })).data.error, 'visibility_invalid')
  assert.equal((await info(anna)).uploads.length, 0)
  // 20 GB pro Tag
  for (let i = 0; i < 10; i++) assert.equal((await begin(bob, 2 * GB, { name: `${i}.mp4` })).status, 200)
  assert.equal((await begin(bob, 1, { name: 'zu viel.mp4' })).status, 429)
  app.db.exec('DELETE FROM video_uploads')
})

test('in Stücken, mit Unterbruch, und danach im Album ohne Ort', async () => {
  const data = film()
  const { id } = (await begin(anna, data.length)).data
  assert.deepEqual((await put(anna, id, 0, data.subarray(0, 1000))).data, { received: 1000, complete: false })
  // Fremde kommen nicht heran
  for (const c of [bob, guest]) assert.ok([401, 404].includes((await put(c, id, 1000, data.subarray(1000))).status))
  assert.equal((await bob.req(`/api/video-uploads/${id}`, 'DELETE')).status, 404)
  // Dasselbe Stück nochmals, oder eines mit Lücke: Die Antwort sagt, wo es weitergeht
  for (const at of [0, 5000]) assert.deepEqual([(await put(anna, id, at, data.subarray(at, at + 10))).data.received, fs.statSync(path.join(app.dir, 'uploads', id)).size], [1000, 1000])
  assert.equal((await put(anna, id, 1000, Buffer.concat([data.subarray(1000), Buffer.from('x')]))).status, 409, 'mehr als angekündigt')
  // Seite neu geladen, dieselbe Datei nochmals gewählt
  assert.equal((await info(anna)).uploads[0].state, 'receiving')
  const again = (await begin(anna, data.length)).data
  assert.deepEqual([again.id, again.received], [id, 1000])
  assert.equal((await put(anna, id, 1000, data.subarray(1000))).data.complete, true)
  assert.equal((await put(anna, id, 1000, data.subarray(1000))).data.complete, true, 'Antwort verloren, nochmals geschickt')

  await until(async () => (await info(anna)).mine.length === 1, 'kam nicht ins Album')
  const [mine] = (await info(anna)).mine
  const stored = app.immich.guest.get(mine.id)
  assert.ok(stored.data.equals(data), 'Immich bekam die ganze Datei')
  assert.deepEqual([stored.name, stored.date], ['Fahrt.mov', new Date(1780000000000).toISOString()])
  await until(() => files().length === 0, 'Zwischenordner nicht geleert')

  const seen = (await bob.req(`/api/albums/${album}/assets`)).data.find((p) => p.id === mine.id)
  assert.deepEqual([seen.by, seen.video.sec, seen.dl], ['Anna', 1, seen.video.ready])
  assert.ok(!(await guest.req(`/api/albums/${album}/assets`)).data.some((p) => p.id === mine.id))
  await app.tick()
  await until(async () => (await info(anna)).mine[0].video.ready, 'nicht abspielbar')
  const played = await bob.file(`/api/video/${mine.id}`)
  assert.equal(played.status, 200)
  assert.ok(data.includes('+78.2200') && !played.data.includes('+78.2200'))
  assert.equal((await guest.file(`/api/video/${mine.id}`)).status, 404)
  // Auch die Person selbst bekommt das Original nie
  const own = await anna.file(`/api/download/${mine.id}`)
  assert.ok(own.status === 200 && own.data.equals(played.data))

  // Dieselbe Datei von jemand anderem
  await whole(bob, data)
  await until(async () => (await info(bob)).uploads[0]?.state === 'failed', 'nicht erkannt')
  assert.equal((await info(bob)).uploads[0].error, 'taken')

  assert.equal((await anna.req(`/api/contributions/${mine.id}`, 'DELETE')).status, 200)
  assert.equal((await bob.file(`/api/video/${mine.id}`)).status, 404)
  assert.equal(stored.trashed, true)
})

test('nur echte Videos kommen durch', async () => {
  const n = app.immich.guest.size
  // Ein MP4-Kopf ohne Film fällt erst am Schluss auf
  for (const data of [JPG, Buffer.alloc(100), Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(200)])]) {
    const { id } = (await begin(anna, data.length)).data
    assert.equal((await put(anna, id, 0, data)).status, 415)
    assert.equal(row(id), undefined)
  }
  const { id } = (await begin(anna, 100 * 1024 * 1024)).data
  assert.equal((await put(anna, id, 0, Buffer.alloc(10 * 1024 * 1024 + 1))).status, 413)
  assert.equal((await anna.req(`/api/video-uploads/${id}`, 'DELETE')).status, 200)
  assert.deepEqual([files(), app.immich.guest.size], [[], n])
})

test('ist Immich weg, kommt das Video mit dem nächsten Takt', async () => {
  app.immich.failUpload = true
  const id = await whole(anna, film(), { groups: [trav, pub] })
  await until(() => app.log().includes('Hochladen fehlgeschlagen'), 'kein Versuch')
  assert.equal(row(id).state, 'queued')
  assert.equal(files().length, 1)
  app.immich.failUpload = false
  await app.tick()
  await until(() => row(id).state === 'done', 'nicht nachgeholt')
  assert.ok((await guest.req(`/api/albums/${album}/assets`)).data.some((p) => p.video))
})

test('Abgebrochenes verschwindet nach 24 Stunden, Dateien ohne Eintrag sofort', async () => {
  const { id } = (await begin(anna, 5000)).data
  await put(anna, id, 0, film().subarray(0, 1000))
  fs.writeFileSync(path.join(app.dir, 'uploads', uuid(77)), 'x')
  await app.tick()
  await until(() => files().length === 1, 'verwaiste Datei blieb')
  assert.ok(row(id))
  app.db.prepare('UPDATE video_uploads SET updated_at = updated_at - 90000000 WHERE id = ?').run(id)
  await app.tick()
  await until(() => files().length === 0 && !row(id), 'Abgebrochenes blieb')
})
