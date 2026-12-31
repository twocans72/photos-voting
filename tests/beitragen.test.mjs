import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { Client, startApp, uuid } from './helpers.mjs'
import { JPG, PNG } from './bilder.mjs'

const [BEAR, ICE] = [1, 11].map(uuid)
const albums = [
  { id: uuid(901), name: 'photos_svalbard', cover: BEAR, assets: [BEAR] },
  { id: uuid(902), name: 'photos_island', cover: ICE, assets: [ICE] },
]
let app, admin, anon, family, anna, bob, stranger
let svalbard, island, pub, fam, trav
let serial = 0
/** Ein gültiges JPEG mit eigenem Inhalt, damit Immich es nicht als Duplikat sieht. */
const jpg = () => Buffer.concat([JPG, Buffer.from(`#${++serial}`)])
const up = (c, groups, file = jpg(), album = svalbard, name = 'IMG_1.JPG') =>
  c.upload(`/api/albums/${album}/contributions?name=${encodeURIComponent(name)}&date=1780000000000${groups === null ? '' : `&groups=${groups}`}`, file)
const ids = async (c, album = svalbard) => {
  const r = await c.req(`/api/albums/${album}/assets`)
  return r.status === 200 ? r.data.map((p) => p.id) : r.status
}
const sees = async (c, id) => {
  const listed = (await ids(c)).includes?.(id) || false
  // Der Admin bekommt jedes Vorschaubild, auch ausserhalb der Alben
  if (c !== admin) assert.equal((await c.req(`/api/proxy/thumbnail/${id}`)).status === 200, listed, 'Liste und Direktlink sind sich einig')
  return listed
}

before(async () => {
  app = await startApp(albums)
  admin = await app.admin()
  await admin.req('/api/admin/sync', 'POST')
  const id = (n) => app.db.prepare('SELECT id FROM albums WHERE title = ?').get(n).id
  svalbard = id('photos_svalbard')
  island = id('photos_island')
  for (const a of [svalbard, island]) await admin.req(`/api/admin/albums/${a}`, 'PATCH', { title_de: `Album ${a}`, is_visible: true })
  pub = app.db.prepare('SELECT id FROM groups WHERE is_public = 1').get().id
  fam = (await admin.req('/api/admin/groups', 'POST', { name: 'Familie' })).data.id
  trav = (await admin.req('/api/admin/groups', 'POST', { name: 'Mitreisende' })).data.id
  await admin.req(`/api/admin/groups/${fam}/members`, 'POST', { emails: 'tante@example.com' })
  await admin.req(`/api/admin/groups/${trav}/members`, 'POST', { emails: 'anna@example.com, bob@example.com' })
  await admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds: [pub, fam, trav] })
  anon = new Client(app.base)
  family = await app.login('tante@example.com')
  anna = await app.login('anna@example.com')
  bob = await app.login('bob@example.com')
  stranger = await app.login('fremd@example.com')
})
after(() => {
  if (process.env.SHOW_LOG) console.log(app?.log())
  return app?.stop()
})

test('hochladen darf nur, wer es im Admin bekommen hat', async () => {
  assert.equal((await up(anna, trav)).status, 403)
  assert.equal((await anna.req(`/api/albums/${svalbard}/ratings`)).data.album.contribute, false)
  // Öffentlich darf nie beitragen
  assert.equal((await admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds: [pub, fam, trav], contributeIds: [pub] })).status, 400)
  assert.equal((await admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds: [pub, fam, trav], contributeIds: [trav] })).status, 200)
  assert.ok(app.immich.shared.has(albums[0].id), 'Album ist mit «Gäste» geteilt')
  assert.equal((await anna.req(`/api/albums/${svalbard}/ratings`)).data.album.contribute, true)

  await anna.req('/api/account', 'PATCH', { name: ' Anna  K. ' })
  await bob.req('/api/account', 'PATCH', { name: 'Bob' })
  await family.req('/api/account', 'PATCH', { name: 'Tante' })
  assert.equal((await up(anon, pub)).status, 401)
  assert.equal((await up(family, fam)).status, 403)
  assert.equal((await up(stranger, pub)).status, 403)
  assert.equal((await up(anna, trav, jpg(), island)).status, 404)
  assert.equal(app.immich.guest.size, 0)
})

test('die eigene Gruppe ist fest dabei, die anderen Gruppen am Album und immer «Öffentlich» stehen zur Wahl', async () => {
  assert.equal((await up(anna, null)).data.error, 'visibility_missing')
  assert.equal((await up(anna, 9999)).data.error, 'visibility_invalid')
  assert.equal((await up(anna, 'x')).data.error, 'visibility_invalid')
  const info = (await anna.req(`/api/albums/${svalbard}/contributions`)).data
  assert.deepEqual(info.choices.map((c) => [c.id, c.own]), [[trav, 1], [fam, 0], [pub, 0]])
  // Gruppen ohne Zugriff aufs Album erscheinen nicht; «Öffentlich» bleibt, auch wenn das Album es nicht ist
  const far = (await admin.req('/api/admin/groups', 'POST', { name: 'Verein' })).data.id
  await admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds: [fam, trav], contributeIds: [trav] })
  assert.deepEqual((await anna.req(`/api/albums/${svalbard}/contributions`)).data.choices.map((c) => c.id), [trav, fam, pub])
  assert.equal((await up(anna, far)).data.error, 'visibility_invalid')
  await admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds: [pub, fam, trav], contributeIds: [trav] })
  assert.equal(app.immich.guest.size, 0)
})

test('jede Wahl zeigt das Foto sofort genau den richtigen Leuten', async () => {
  for (const [groups, who] of [
    [`${pub}`, { anon: true, family: true, bob: true }],
    [`${trav}`, { anon: false, family: false, bob: true }],
    [`${fam}`, { anon: false, family: true, bob: true }],
    ['', { anon: false, family: false, bob: true }],
  ]) {
    const r = await up(anna, groups)
    assert.equal(r.status, 200)
    const people = { anon, family, bob }
    for (const [name, expected] of Object.entries(who)) assert.equal(await sees(people[name], r.data.id), expected, `${name} bei «${groups}»`)
    assert.equal(await sees(anna, r.data.id), true)
    assert.equal(await sees(admin, r.data.id), true)
    // Der nächste Abgleich mit Immich ändert daran nichts
    await app.tick()
    for (const [name, expected] of Object.entries(who)) assert.equal(await sees(people[name], r.data.id), expected)
  }
  const photo = (await anna.req(`/api/albums/${svalbard}/assets`)).data.find((p) => p.own)
  assert.equal(photo.by, 'Anna K.')
  const file = [...app.immich.guest.values()][0]
  assert.equal(file.name, 'IMG_1.jpg')
  assert.equal(file.date, new Date(1780000000000).toISOString())
})

test('nur echte Bilder bis 50 MB kommen durch', async () => {
  const n = app.immich.guest.size
  assert.equal((await up(anna, trav, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 415)
  assert.equal((await up(anna, trav, Buffer.alloc(0))).status, 415)
  assert.equal((await up(anna, trav, Buffer.concat([JPG, Buffer.alloc(50 * 1024 * 1024)]))).status, 413)
  assert.equal(app.immich.guest.size, n)
  // Pfade und Sonderzeichen im Namen landen nicht in Immich
  const r = await up(anna, '', PNG, svalbard, '../../etc/pass<wd>.exe')
  assert.equal(app.immich.guest.get(r.data.id).name, 'pass_wd_.png')
})

test('eigene Fotos ändern und löschen, fremde nie', async () => {
  const file = jpg()
  const { id } = (await up(anna, '', file)).data
  assert.equal((await bob.req(`/api/contributions/${id}`, 'PATCH', { groups: [trav] })).status, 404)
  assert.equal((await bob.req(`/api/contributions/${id}`, 'DELETE')).status, 404)
  assert.equal((await anon.req(`/api/contributions/${id}`, 'DELETE')).status, 404)
  assert.equal((await anna.req(`/api/contributions/${BEAR}`, 'DELETE')).status, 404)
  assert.equal((await anna.req(`/api/contributions/${id}`, 'PATCH', { groups: [9999] })).status, 400)
  assert.equal((await anna.req(`/api/contributions/${id}`, 'PATCH', { groups: [fam] })).status, 200)
  assert.equal(await sees(family, id), true)
  assert.equal((await anna.req(`/api/contributions/${id}`, 'PATCH', { groups: [trav] })).status, 200)
  assert.equal(await sees(bob, id), true)
  // Dieselbe Datei von jemand anderem: nicht übernehmen
  assert.equal((await up(bob, pub, file)).data.error, 'taken')
  assert.equal(await sees(anon, id), false)

  await bob.req(`/api/albums/${svalbard}/ratings`, 'POST', { assetId: id, value: 4 })
  await bob.req('/api/favorites', 'POST', { albumId: svalbard, assetId: id, on: true })
  assert.equal((await anna.req(`/api/contributions/${id}`, 'DELETE')).status, 200)
  assert.equal(app.immich.guest.get(id).trashed, true)
  for (const c of [anna, bob, admin]) assert.equal(await sees(c, id), false)
  for (const t of ['album_assets', 'asset_access', 'asset_groups', 'asset_credits', 'ratings', 'favorites', 'contributions']) {
    assert.equal(app.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE asset_id = ?`).get(id).n, 0, t)
  }
  // Nach dem Löschen lässt sich dieselbe Datei wieder hochladen
  assert.equal((await up(anna, trav, file)).data.id, id)
  assert.equal(app.immich.guest.get(id).trashed, false)
  assert.equal(await sees(bob, id), true)
})

test('scheitert Immich mittendrin, bleibt nichts Halbes zurück', async () => {
  const before = (await anna.req(`/api/albums/${svalbard}/contributions`)).data.mine.length
  app.immich.failAdd = true
  assert.equal((await up(anna, pub)).status, 502)
  app.immich.failAdd = false
  assert.equal((await anna.req(`/api/albums/${svalbard}/contributions`)).data.mine.length, before)
  assert.equal([...app.immich.guest.values()].at(-1).trashed, true)
})

test('Bilder von «Gäste» ohne Zuordnung bleiben beim Admin', async () => {
  const lost = uuid(4999)
  app.immich.guest.set(lost, { data: jpg(), trashed: false })
  albums[0].assets.push(lost)
  for (const c of [anon, bob, family]) assert.equal(await sees(c, lost), false)
  assert.equal(await sees(admin, lost), true)
})

test('Download nur mit Recht, und ohne Standort', async () => {
  const { id } = (await up(anna, trav)).data
  app.immich.originals.set(BEAR, JPG)
  for (const c of [anon, bob, family]) assert.equal((await c.file(`/api/download/${id}`)).status, 404)
  assert.equal((await admin.req(`/api/admin/groups/${trav}`, 'PATCH', { can_download: true })).status, 200)
  for (const c of [anon, family]) assert.equal((await c.file(`/api/download/${id}`)).status, 404)

  for (const [c, asset] of [[anna, id], [bob, id], [bob, BEAR]]) {
    const r = await c.file(`/api/download/${asset}`)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('content-type'), 'image/jpeg')
    assert.ok(JPG.includes('GEHEIM') && !r.data.includes('GEHEIM'))
    // Exif nur noch mit der Drehung, kein GPS-Verweis (Feld 8825)
    assert.ok(r.data.includes(Buffer.from('4d4d002a0000000800010112000300000001000600000000', 'hex')))
    assert.ok(!r.data.includes(Buffer.from('8825', 'hex')))
    assert.equal(r.data.subarray(-2).toString('hex'), 'ffd9')
  }
  const list = (await bob.req(`/api/albums/${svalbard}/assets`)).data
  assert.equal(list.find((p) => p.id === id).dl, true)
  assert.ok((await family.req(`/api/albums/${svalbard}/assets`)).data.every((p) => !p.dl))

  const png = (await anna.req(`/api/albums/${svalbard}/contributions`)).data.mine.find((m) => app.immich.guest.get(m.id).data.equals(PNG)).id
  const p = await anna.file(`/api/download/${png}`)
  assert.equal(p.headers.get('content-type'), 'image/png')
  assert.ok(PNG.includes('GEHEIM') && !p.data.includes('GEHEIM') && !p.data.includes('eXIf'))

  // HEIC: das JPEG aus Immich, nie das Original
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.from('GPS-GEHEIM-und-Bilddaten')])
  const h = (await up(anna, trav, heic, svalbard, 'IMG.HEIC')).data.id
  assert.equal((await bob.file(`/api/download/${h}`)).status, 502)
  app.immich.jpeg = JPG
  const j = await bob.file(`/api/download/${h}`)
  assert.equal(j.headers.get('content-type'), 'image/jpeg')
  assert.ok(!j.data.includes('GEHEIM'))
})

test('die Sammelmail meldet Beiträge nur Leuten, die sie sehen, und nie der Person selbst', async () => {
  app.db.exec(`UPDATE albums SET announced = 1; UPDATE album_assets SET notified = 1; UPDATE users SET notify = 1; DELETE FROM settings WHERE key = 'last_digest_at'`)
  await up(anna, trav)
  await up(anna, '')
  app.db.exec('UPDATE album_assets SET first_seen = 1 WHERE notified = 0')
  const n = app.mails.length
  await app.tick()
  assert.deepEqual(app.mails.slice(n).map((m) => m.to), ['bob@example.com'])
})

test('der Admin löscht Beiträge, aber nie eigene Bilder', async () => {
  const { id } = (await up(anna, trav)).data
  assert.equal((await admin.req('/api/admin/photos', 'DELETE', { assetIds: [id, BEAR] })).status, 400)
  assert.equal(await sees(anna, id), true)
  assert.equal((await admin.req('/api/admin/photos', 'DELETE', { assetIds: [id] })).status, 200)
  assert.equal(await sees(anna, id), false)
  assert.ok(app.immich.log.every((l) => !/^test (DELETE|POST \/api\/assets)/.test(l)), 'Der Schlüssel des Betreibers löscht und lädt nie')
})

test('Name ändern zieht bei den eigenen Fotos mit, ausser der Admin hat einen anderen gesetzt', async () => {
  const a = (await up(anna, trav)).data.id
  const b = (await up(anna, trav)).data.id
  await admin.req('/api/admin/photos', 'POST', { assetIds: [b], credit: 'Annas Mann' })
  await anna.req('/api/account', 'PATCH', { name: 'Anna Keller' })
  const by = Object.fromEntries((await bob.req(`/api/albums/${svalbard}/assets`)).data.map((p) => [p.id, p.by]))
  assert.equal(by[a], 'Anna Keller')
  assert.equal(by[b], 'Annas Mann')
})

test('Konto löschen: private Fotos gehen immer, die anderen nach Wahl', async () => {
  const shared = (await up(anna, trav)).data.id
  const secret = (await up(anna, '')).data.id
  // «Nur ich» gibt es nur noch an älteren Beiträgen
  app.db.prepare('DELETE FROM asset_groups WHERE asset_id = ?').run(secret)
  assert.equal((await anna.req('/api/account', 'DELETE', {})).status, 200)
  assert.equal(await sees(bob, shared), true)
  assert.equal(await sees(admin, secret), false)
  assert.equal(app.immich.guest.get(secret).trashed, true)

  const mine = (await up(bob, trav)).data.id
  assert.equal((await bob.req('/api/account', 'DELETE', { photos: true })).status, 200)
  assert.equal(await sees(admin, mine), false)
  assert.equal(app.immich.guest.get(mine).trashed, true)
})
