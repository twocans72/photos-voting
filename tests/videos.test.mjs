import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Client, startApp, uuid } from './helpers.mjs'

// Braucht ffmpeg im Pfad, wie das Image
const PHOTO = uuid(1)
const [WEB, RAW, HEVC, SECRET, LATE] = [2, 3, 4, 5, 6].map(uuid)
const reise = { id: uuid(901), name: 'reise', cover: PHOTO, assets: [PHOTO, WEB, RAW, HEVC, SECRET] }
const PLACE = '+78.2200+015.6500/'

let app, admin, anon, family, album, pub, fam, dir, original
const until = async (check) => {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.fail('Video wurde nicht vorbereitet:\n' + app.log())
}
const state = (id) => app.db.prepare('SELECT state FROM asset_video WHERE asset_id = ?').get(id)?.state
const get = (c, id, range) => fetch(`${app.base}/api/video/${id}`, { headers: { cookie: Object.entries(c.cookies).map(([k, v]) => `${k}=${v}`).join('; '), ...(range ? { range } : {}) } })
const photos = async (c) => Object.fromEntries((await c.req(`/api/albums/${album}/assets`)).data.map((p) => [p.id, p]))

function film(codec) {
  const file = path.join(app.dir, `${codec}.mov`)
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', codec, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-metadata', `location=${PLACE}`, '-metadata', 'comment=GEHEIM', '-metadata:s:v', 'handler_name=GEHEIM', file])
  return fs.readFileSync(file)
}

before(async () => {
  app = await startApp([reise])
  dir = path.join(app.dir, 'videos')
  original = film('libx264')
  assert.ok(original.includes('+78.2200'), 'das Testvideo enthält einen Ort')
  const { meta, films } = app.immich
  const video = (id, data, size) => {
    films.set(id, data)
    meta.set(id, { type: 'VIDEO', duration: 61_400, exifInfo: { fileSizeInByte: size } })
  }
  video(WEB, Buffer.from('webfassung'), 5000)
  video(RAW, original, original.length)
  const h265 = film('libx265')
  video(HEVC, h265, h265.length)
  video(SECRET, Buffer.from('nur familie'), 5000)
  video(LATE, Buffer.from('spaeter'), 5000)
  admin = await app.admin()
  await admin.req('/api/admin/sync', 'POST')
  album = app.db.prepare('SELECT id FROM albums').get().id
  await admin.req(`/api/admin/albums/${album}`, 'PATCH', { title_de: 'Reise', is_visible: true })
  pub = app.db.prepare('SELECT id FROM groups WHERE is_public = 1').get().id
  fam = (await admin.req('/api/admin/groups', 'POST', { name: 'Familie' })).data.id
  await admin.req(`/api/admin/groups/${fam}`, 'PATCH', { can_download: true })
  await admin.req(`/api/admin/groups/${fam}/members`, 'POST', { emails: 'familie@example.com' })
  await admin.req(`/api/admin/albums/${album}/groups`, 'PUT', { groupIds: [pub, fam] })
  await admin.req('/api/admin/photos', 'POST', { assetIds: [SECRET], groups: [fam] })
  // Wie vor dem Umbau: Das Album kennt erst seine Fotos und ist angekündigt
  app.db.exec(`DELETE FROM album_assets WHERE asset_id != '${PHOTO}'; DELETE FROM asset_video; UPDATE albums SET videos_seen = 0, announced = 1; UPDATE album_assets SET notified = 1`)
  await app.tick()
  await until(() => state(RAW) === 'copy' && state(HEVC) === 'waiting' && state(WEB) === 'immich' && state(SECRET) === 'immich')
  anon = new Client(app.base)
  family = await app.login('familie@example.com')
})
after(() => app?.stop())

test('Videos stehen im Album, mit Dauer und Stand', async () => {
  const seen = await photos(anon)
  assert.deepEqual(seen[WEB].video, { sec: 61, ready: true })
  assert.equal(seen[HEVC].video.ready, false)
  assert.equal(seen[PHOTO].video, undefined)
  assert.equal(seen[SECRET], undefined)
  assert.ok((await photos(family))[SECRET])
  const [a] = (await anon.req('/api/albums')).data
  assert.deepEqual([a.asset_count, a.video_count], [4, 3])
})

test('vorhandene Videos lösen keine Mail aus, spätere schon', () => {
  const rows = () => Object.fromEntries(app.db.prepare('SELECT asset_id, notified FROM album_assets').all().map((r) => [r.asset_id, r.notified]))
  assert.deepEqual(Object.values(rows()), [1, 1, 1, 1, 1])
  reise.assets.push(LATE)
  return app.tick().then(() => assert.equal(rows()[LATE], 0))
})

test('ein Video bekommt nur, wer es sehen darf', async () => {
  assert.equal(await (await get(anon, WEB)).text(), 'webfassung')
  assert.equal(await (await get(family, SECRET)).text(), 'nur familie')
  assert.equal((await get(anon, SECRET)).status, 404)
  assert.equal((await get(anon, uuid(99))).status, 404)
  assert.equal((await get(anon, PHOTO)).status, 503)
  app.db.exec('UPDATE albums SET is_visible = 0')
  assert.equal((await get(family, WEB)).status, 404)
  app.db.exec('UPDATE albums SET is_visible = 1')
})

test('Spulen: Stücke kommen von Immich und aus der eigenen Kopie', async () => {
  const part = await get(anon, WEB, 'bytes=3-6')
  assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 3-6/10', 'fass'])
  const whole = Buffer.from(await (await get(anon, RAW)).arrayBuffer())
  for (const [range, want] of [['bytes=0-', whole], ['bytes=10-19', whole.subarray(10, 20)], ['bytes=-5', whole.subarray(-5)], [`bytes=5-${whole.length + 50}`, whole.subarray(5)]]) {
    const r = await get(anon, RAW, range)
    assert.equal(r.status, 206, range)
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(want), range)
  }
  assert.equal((await get(anon, RAW, `bytes=${whole.length}-`)).status, 416)
})

test('ein Original geht nie hinaus, die Kopie hat keinen Ort mehr', async () => {
  const copy = Buffer.from(await (await get(anon, RAW)).arrayBuffer())
  for (const word of ['+78.2200', 'GEHEIM']) assert.ok(!copy.includes(word), word)
  const file = path.join(dir, `${RAW}.mp4`)
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]))
  assert.deepEqual(info.streams.map((s) => s.codec_name), ['h264', 'aac'])
  assert.equal((await get(anon, HEVC)).status, 503)

  // Immich löscht seine Webfassung: Ab jetzt käme das Original
  app.immich.films.set(WEB, original)
  app.db.prepare('UPDATE asset_video SET size = ? WHERE asset_id = ?').run(original.length, WEB)
  app.immich.meta.get(WEB).exifInfo.fileSizeInByte = original.length
  for (const range of [undefined, 'bytes=0-']) assert.equal((await get(anon, WEB, range)).status, 503)
  await until(() => state(WEB) === 'copy')
  assert.ok(!Buffer.from(await (await get(anon, WEB)).arrayBuffer()).includes('+78.2200'))
})

test('sobald Immich eine Webfassung hat, läuft auch das HEVC-Video', async () => {
  app.immich.films.set(HEVC, Buffer.from('umgerechnet'))
  await app.tick()
  await until(() => state(HEVC) === 'immich')
  assert.equal(await (await get(anon, HEVC)).text(), 'umgerechnet')
})

test('herunterladen: mit Recht, ohne Ort, nie das Original', async () => {
  const seen = await photos(family)
  assert.deepEqual([seen[PHOTO].dl, seen[RAW].dl, seen[SECRET].dl], [true, true, true])
  assert.equal((await photos(anon))[RAW].dl, false)
  for (const id of [RAW, SECRET]) for (const q of ['', '?check']) assert.equal((await anon.file(`/api/download/${id}${q}`)).status, 404)
  for (const c of [family, admin]) {
    const r = await c.file(`/api/download/${RAW}`)
    assert.deepEqual([r.status, r.headers.get('content-type'), r.headers.get('content-disposition')], [200, 'video/mp4', `attachment; filename="peduzzi-photos-${RAW.slice(0, 8)}.mp4"`])
    assert.ok(r.data.equals(fs.readFileSync(path.join(dir, `${RAW}.mp4`))))
    for (const word of ['+78.2200', 'GEHEIM']) assert.ok(!r.data.includes(word), word)
  }
  assert.equal((await family.file(`/api/download/${SECRET}`)).data.toString(), 'nur familie')
  assert.equal((await family.file(`/api/download/${SECRET}?check`)).status, 204)
  // Wartet noch auf Immich: weder das Original noch ein Standbild
  app.db.prepare("UPDATE asset_video SET state = 'waiting' WHERE asset_id = ?").run(SECRET)
  assert.equal((await photos(family))[SECRET].dl, false)
  for (const c of [family, admin]) assert.equal((await c.file(`/api/download/${SECRET}`)).status, 404)
  // Immich gäbe inzwischen das Original heraus
  app.db.prepare("UPDATE asset_video SET state = 'immich', size = ? WHERE asset_id = ?").run('nur familie'.length, SECRET)
  assert.equal((await family.file(`/api/download/${SECRET}?check`)).status, 503)
})

test('Videos: Favorit ja, Stimme nein, und die Suche kennt sie', async () => {
  assert.equal((await family.req(`/api/albums/${album}/ratings`, 'POST', { assetId: RAW, value: 3 })).status, 400)
  const heart = await family.req('/api/favorites', 'POST', { albumId: album, assetId: RAW, on: true })
  assert.deepEqual([heart.status, heart.data.rating], [200, null])
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM ratings').get().n, 0)
  assert.equal((await family.req('/api/favorites')).data[0].video, 1)
  const found = (await family.req('/api/search')).data.photos
  assert.equal(found.find((p) => p.id === RAW).video.sec, 61)
  assert.equal(found.find((p) => p.id === PHOTO).video, undefined)
})

test('Kopien verschwinden mit dem Video aus dem Album', async () => {
  const file = path.join(dir, `${RAW}.mp4`)
  assert.ok(fs.existsSync(file))
  reise.assets.splice(reise.assets.indexOf(RAW), 1)
  await app.tick()
  await until(() => !fs.existsSync(file))
  assert.equal(state(RAW), undefined)
})
