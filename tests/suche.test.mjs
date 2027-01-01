import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { Client, startApp, uuid } from './helpers.mjs'
import { JPG } from './bilder.mjs'
import { byText, fromQuery, NO_FILTERS, search, toggle, toQuery } from '../src/lib/searchFilter.ts'

const [BEAR, GLACIER, CREW, BLURRY] = [1, 2, 3, 4].map(uuid)
const ICE = uuid(11)
const HIDDEN = uuid(21)
const albums = [
  { id: uuid(901), name: 'photos_svalbard', cover: BEAR, assets: [BEAR, GLACIER, CREW, BLURRY] },
  { id: uuid(902), name: 'photos_island', cover: ICE, assets: [ICE, BEAR] },
  { id: uuid(903), name: 'privat', cover: HIDDEN, assets: [HIDDEN] },
]
const tag = (value) => ({ name: value.split('/').at(-1), value })
const person = (name, isHidden = false) => ({ name, isHidden })

let app, admin, anon, family, traveller, svalbard, island, pub, fam, trav
const found = async (c) => (await c.req('/api/search')).data
const ids = async (c) => (await found(c)).photos.map((p) => p.id).sort()
const one = async (c, id) => (await found(c)).photos.find((p) => p.id === id)

before(async () => {
  app = await startApp(albums)
  const { meta } = app.immich
  meta.set(BEAR, { tags: [tag('Eisbär'), tag('Natur/Eis'), tag('Anna')], people: [person('Anna'), person('Geheim', true), person('')], exifInfo: { country: 'Svalbard and Jan Mayen', city: 'Longyearbyen' } })
  meta.set(CREW, { tags: [tag('Schiff'), tag('Personen/Bruno')], people: [person('Anna'), person('Bruno')] })
  meta.set(GLACIER, { tags: [tag('Natur/Eis')], localDateTime: '2025-12-31T23:30:00.000Z', fileCreatedAt: '2026-01-01T05:30:00.000Z' })
  meta.set(ICE, { tags: [tag('googlephotos-3'), tag('googlephotos'), tag('Küste')], exifInfo: { make: 'Canon', model: 'Canon EOS R5', lensModel: 'XCD 35-100E@35', country: 'Iceland', city: 'Vík' } })
  admin = await app.admin()
  await admin.req('/api/admin/sync', 'POST')
  const id = (name) => app.db.prepare('SELECT id FROM albums WHERE title = ?').get(name).id
  svalbard = id('photos_svalbard')
  island = id('photos_island')
  for (const [a, title_de] of [[svalbard, 'Svalbard'], [island, 'Island']]) await admin.req(`/api/admin/albums/${a}`, 'PATCH', { title_de, is_visible: true })
  pub = app.db.prepare('SELECT id FROM groups WHERE is_public = 1').get().id
  fam = (await admin.req('/api/admin/groups', 'POST', { name: 'Familie' })).data.id
  trav = (await admin.req('/api/admin/groups', 'POST', { name: 'Mitreisende' })).data.id
  await admin.req(`/api/admin/groups/${fam}/members`, 'POST', { emails: 'familie@example.com' })
  await admin.req(`/api/admin/groups/${trav}/members`, 'POST', { emails: 'reise@example.com' })
  await admin.req(`/api/admin/albums/${svalbard}/groups`, 'PUT', { groupIds: [fam, trav], contributeIds: [trav] })
  await admin.req(`/api/admin/albums/${island}/groups`, 'PUT', { groupIds: [pub] })
  await admin.req('/api/admin/photos', 'POST', { assetIds: [CREW], groups: [trav] })
  await admin.req('/api/admin/photos', 'POST', { assetIds: [BLURRY], groups: [] })
  await app.tick()
  anon = new Client(app.base)
  family = await app.login('familie@example.com')
  traveller = await app.login('reise@example.com')
})
after(() => {
  if (process.env.SHOW_LOG) console.log(app?.log())
  return app?.stop()
})

test('die Suche liefert genau die erlaubten Bilder, jedes einmal', async () => {
  assert.deepEqual(await ids(anon), [BEAR, ICE].sort())
  assert.deepEqual(await ids(family), [BEAR, GLACIER, ICE].sort())
  assert.deepEqual(await ids(traveller), [BEAR, GLACIER, CREW, ICE].sort())
  assert.deepEqual(await ids(admin), [BEAR, GLACIER, CREW, BLURRY, ICE, HIDDEN].sort())
})

test('ausgeschaltete Alben sieht nur der Admin, auf keinem Weg sonst jemand', async () => {
  const hidden = app.db.prepare('SELECT id FROM albums WHERE title = ?').get('privat').id
  assert.deepEqual((await found(admin)).albums.map((a) => [a.title, a.hidden]), [['Svalbard', false], ['Island', false], ['privat', true]])
  assert.equal((await admin.req(`/api/albums/${hidden}/assets`)).data[0].id, HIDDEN)
  assert.equal((await admin.req('/api/albums')).data.length, 2, 'die Startseite zeigt weiterhin nur eingeschaltete')

  // Selbst eine Gruppe am ausgeschalteten Album und am Bild öffnet nichts
  await admin.req(`/api/admin/albums/${hidden}/groups`, 'PUT', { groupIds: [pub, fam] })
  await admin.req('/api/admin/photos', 'POST', { assetIds: [HIDDEN], groups: [pub, fam] })
  await admin.req('/api/admin/view-as', 'POST', { groupId: fam })
  const asFamily = await ids(admin)
  await admin.req('/api/admin/view-as', 'POST', { groupId: null })
  assert.ok(!asFamily.includes(HIDDEN))
  for (const c of [anon, family]) {
    assert.doesNotMatch(JSON.stringify(await found(c)), new RegExp(`${HIDDEN}|privat`))
    assert.ok(!(await c.req('/api/search', 'POST', { query: 'x', albums: [hidden] })).data.ids.includes(HIDDEN))
    for (const url of [`/api/albums/${hidden}/assets`, `/api/albums/${hidden}/ratings`, `/api/proxy/thumbnail/${HIDDEN}`, `/api/download/${HIDDEN}`]) assert.equal((await c.req(url)).status, 404, url)
    assert.equal((await c.req(`/api/albums/${hidden}/ratings`, 'POST', { assetId: HIDDEN, value: 3 })).status, 404)
  }
  assert.equal((await family.req('/api/favorites', 'POST', { albumId: hidden, assetId: HIDDEN, on: true })).status, 400)
  assert.equal(app.immich.smart, undefined, 'Immich wird für ein fremdes Album gar nicht gefragt')
})

test('von wem ein Bild ist, sagt Immich; ein von Hand gesetzter Name geht vor', async () => {
  app.immich.meta.set(ICE, { ...app.immich.meta.get(ICE), ownerId: uuid(702), owner: { name: 'Rea' } })
  app.db.prepare('UPDATE asset_meta SET read_at = 0 WHERE asset_id = ?').run(ICE)
  await app.tick()
  const inAlbum = async () => (await anon.req(`/api/albums/${island}/assets`)).data.find((p) => p.id === ICE).by
  assert.equal(await inAlbum(), 'Rea')
  assert.equal((await one(anon, ICE)).by, 'Rea')
  assert.equal((await one(anon, BEAR)).by, 'Renzo')
  await admin.req('/api/admin/photos', 'POST', { assetIds: [ICE], credit: 'Anna' })
  assert.equal(await inAlbum(), 'Anna')
  assert.equal((await one(anon, ICE)).by, 'Anna')
  await admin.req('/api/admin/photos', 'POST', { assetIds: [ICE], credit: null })
  assert.equal(await inAlbum(), 'Rea')
})

test('ein Bild in zwei Alben verrät das nicht erlaubte nicht', async () => {
  assert.deepEqual((await one(anon, BEAR)).albums, [island])
  assert.deepEqual((await found(anon)).albums.map((a) => a.title), ['Island'])
  assert.deepEqual((await one(family, BEAR)).albums.sort(), [svalbard, island].sort())
})

test('Werte: Kamera ohne doppelten Hersteller, Ort, Stichwort, Tag am Aufnahmeort; Koordinaten nie', async () => {
  const ice = await one(anon, ICE)
  assert.deepEqual([ice.exif.camera, ice.country, ice.place], ['Canon EOS R5', 'Iceland', 'Vík'])
  assert.deepEqual([ice.exif.lens, ice.tags], ['XCD 35-100E', ['Küste']], 'Brennweite und Importvermerke fallen weg')
  const glacier = await one(family, GLACIER)
  assert.deepEqual([glacier.day, glacier.tags, glacier.exif.camera], ['2025-12-31', ['Eis'], 'Hasselblad X2D II 100C'])
  assert.doesNotMatch(JSON.stringify(await found(admin)), /78\.2|latitude/)
})

test('Namen von Personen sieht nur, wer es darf, auch nicht über Stichworte', async () => {
  for (const c of [anon, family, traveller]) assert.doesNotMatch(JSON.stringify((await found(c)).photos), /Anna|Bruno|Geheim/)
  assert.deepEqual((await one(admin, BEAR)).people, ['Anna'])

  await admin.req(`/api/admin/groups/${fam}`, 'PATCH', { can_people: true })
  assert.deepEqual((await one(family, BEAR)).people, ['Anna'])
  assert.deepEqual((await one(family, BEAR)).tags, ['Eisbär', 'Eis', 'Anna'])
  assert.doesNotMatch(JSON.stringify((await found(family)).photos), /Bruno|Geheim/)
  assert.deepEqual((await one(traveller, BEAR)).people, [])
  await admin.req('/api/admin/view-as', 'POST', { groupId: trav })
  assert.deepEqual((await one(admin, BEAR)).people, [])
  await admin.req('/api/admin/view-as', 'POST', { groupId: null })
  // «Öffentlich» bekommt das Recht nie, auch nicht von Hand in der Datenbank
  assert.equal((await admin.req(`/api/admin/groups/${pub}`, 'PATCH', { can_people: true })).status, 404)
  app.db.prepare('UPDATE groups SET can_people = 1 WHERE id = ?').run(pub)
  assert.deepEqual((await one(anon, BEAR)).people, [])
  app.db.prepare('UPDATE groups SET can_people = 0 WHERE id = ?').run(pub)
})

test('eigene Stimmen und Favoriten kommen mit, fremde nur als Summe', async () => {
  await family.req(`/api/albums/${svalbard}/ratings`, 'POST', { assetId: GLACIER, value: 3 })
  await family.req('/api/favorites', 'POST', { albumId: svalbard, assetId: BEAR, on: true })
  await traveller.req(`/api/albums/${svalbard}/ratings`, 'POST', { assetId: CREW, value: 2 })
  const f = await found(family)
  assert.deepEqual(f.mine, { [GLACIER]: 3, [BEAR]: 4 })
  assert.deepEqual(f.favs, [BEAR])
  assert.equal(f.all[CREW], undefined)
  const a = await found(anon)
  assert.deepEqual([a.mine, a.favs, a.all], [{}, [], { [BEAR]: [0, 0, 0, 1] }])
})

test('Beiträge tragen weder Ort noch Stichworte, und Löschen nimmt sie aus der Suche', async () => {
  await traveller.req('/api/account', 'PATCH', { name: 'Cleo' })
  const up = await traveller.upload(`/api/albums/${svalbard}/contributions?groups=${trav}&name=a.jpg&date=1780000000000`, JPG)
  assert.equal(up.status, 200, JSON.stringify(up.data))
  const id = up.data.id
  app.immich.meta.set(id, { tags: [tag('Zuhause')], people: [person('Anna')], exifInfo: { country: 'Switzerland', city: 'Bern' } })
  await app.tick()
  const mine = await one(traveller, id)
  assert.deepEqual([mine.by, mine.own, mine.country, mine.place, mine.tags, mine.people], ['Cleo', true, null, null, [], []])
  assert.equal(await one(family, id), undefined)
  assert.doesNotMatch(JSON.stringify(app.db.prepare('SELECT * FROM asset_meta WHERE asset_id = ?').get(id)), /Bern|Switzerland|Zuhause/)
  assert.equal((await traveller.req(`/api/contributions/${id}`, 'DELETE')).status, 200)
  assert.equal(await one(traveller, id), undefined)
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM asset_meta WHERE asset_id = ?').get(id).n, 0)
})

test('neu gelesen wird nur, was fehlt, sich geändert hat oder älter als ein Tag ist', async () => {
  const reads = async () => {
    const before = app.immich.reads
    await app.tick()
    return app.immich.reads - before
  }
  assert.equal(await reads(), 0)
  app.immich.meta.set(ICE, { updatedAt: '2026-07-01T00:00:00.000Z', tags: [tag('Strand')] })
  assert.equal(await reads(), 1)
  assert.deepEqual((await one(anon, ICE)).tags, ['Strand'])
  app.db.prepare('UPDATE asset_meta SET read_at = 1 WHERE asset_id = ?').run(BEAR)
  assert.equal(await reads(), 1)
})

test('Freitext liefert nur erlaubte Bilder und fragt nur erlaubte Alben ab', async () => {
  const text = async (c, body = { query: 'Bär auf Eis' }) => c.req('/api/search', 'POST', body)
  assert.deepEqual((await text(anon)).data.ids, [BEAR, ICE])
  assert.deepEqual(app.immich.smart.filter.albumIds.any, [albums[1].id])
  assert.deepEqual((await text(family)).data.ids, [BEAR, GLACIER, ICE])
  assert.deepEqual((await text(traveller)).data.ids, [BEAR, GLACIER, CREW, ICE])
  await text(admin)
  assert.deepEqual(app.immich.smart.filter.albumIds.any.toSorted(), albums.map((a) => a.id))
  assert.deepEqual((await text(admin, { query: 'Eis', albums: [island] })).data.ids, [BEAR, ICE])
  assert.deepEqual((await text(family, { query: 'Eis', albums: [island] })).data.ids, [BEAR, ICE])
  for (const body of [{}, { query: '  ' }, { query: { a: 1 } }]) assert.equal((await text(anon, body)).status, 400)
  app.immich.failSmart = true
  assert.equal((await text(anon)).status, 502)
  app.immich.failSmart = false
  // Eine erfundene Absenderadresse vor der echten hilft nicht über die Grenze, eine andere echte schon
  const from = (address) => fetch(`${app.base}/api/search`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': address }, body: '{"query":"Eis"}' }).then((r) => r.status)
  const seen = []
  for (let i = 0; i < 31; i++) seen.push(await from(`10.9.8.${i}, 203.0.113.7`))
  assert.deepEqual([seen[0], seen[29], seen[30]], [200, 200, 429])
  assert.equal(await from('203.0.113.8'), 200)
})

// ── Filterlogik ──
const photo = (id, o) => ({ id, day: '2026-06-01', albums: [1], country: null, place: null, tags: [], people: [], by: 'Renzo', exif: { camera: 'A', lens: null }, ...o })
const list = [
  photo('a', { tags: ['Eis', 'Bär'], country: 'Norway' }),
  photo('b', { tags: ['Eis'], country: 'Iceland', day: '2025-03-01' }),
  photo('c', { tags: ['Bär'], country: 'Norway', exif: { camera: 'B', lens: null } }),
]
const own = { mine: { a: 4 }, favs: new Set(['b']) }
const run = (query) => {
  const r = search(list, fromQuery(query), own)
  return { ids: r.photos.map((p) => p.id).join(''), n: (c) => Object.fromEntries(r.counts[c]) }
}

test('Kategorien mit UND, Länder mit ODER, Stichworte mit UND', () => {
  assert.equal(run('').ids, 'abc')
  assert.equal(run('country=Norway&country=Iceland').ids, 'abc')
  assert.equal(run('tag=Eis&tag=B%C3%A4r').ids, 'a')
  assert.equal(run('country=Norway&camera=B').ids, 'c')
  assert.equal(run('level=0').ids, 'bc')
  assert.equal(run('fav=1').ids, 'b')
  assert.equal(run('from=2026-01-01').ids, 'ac')
  assert.equal(run('year=2025').ids, 'b')
})

test('die Zahl an jedem Wert ist die Trefferzahl nach dem Klick', () => {
  for (const query of ['', 'country=Norway', 'tag=Eis', 'tag=Eis&country=Norway', 'camera=B&tag=Eis']) {
    const f = fromQuery(query)
    const { counts } = search(list, f, own)
    for (const c of ['country', 'tag', 'camera', 'level', 'album']) {
      for (const [v, n] of counts[c]) {
        if (f.picked[c]?.includes(v)) continue
        // Bei ODER: was der Wert allein in dieser Kategorie brächte
        const base = c === 'tag' ? f : { ...f, picked: { ...f.picked, [c]: [] } }
        assert.equal(search(list, toggle(base, c, v), own).photos.length, n, `${query} + ${c}=${v}`)
      }
    }
  }
  assert.deepEqual(run('camera=B&tag=Eis').n('tag'), { Eis: 0 })
})

test('die Adresse gibt die Filter unverändert wieder, Unsinn fällt weg', () => {
  const q = '?q=B%C3%A4r+im+Schnee&album=3&tag=Eis+%26+Schnee&tag=B%C3%A4r&from=2026-01-01'
  assert.equal(toQuery(fromQuery(q)), q)
  assert.deepEqual(fromQuery('?from=gestern&foo=1&tag='), NO_FILTERS)
})

test('Freitext: nur Passendes, die Stichworte zeigen, wo die ähnlichen Treffer aufhören', () => {
  const words = (p) => [...p.tags, p.country || '']
  const of = (photos, q, similar) => byText(photos, q, similar, words)
  const text = (q, similar, photos = list) => of(photos, q, similar).photos.map((p) => p.id).join('')
  assert.equal(text('', ['c']), 'abc')
  assert.equal(text('eis', null), 'ab')
  assert.equal(text('eis norw', null), 'a')
  assert.equal(text('land', null), '', 'mitten im Wort zählt nicht')

  // l, m, n, o: Löwen; u–x ohne Stichworte; e, f, g: andere Tiere
  const zoo = [photo('l', { tags: ['Löwe'] }), photo('m', { tags: ['Lo\u0308win'], country: 'Namibia' }), photo('n', { tags: ['Löwen', 'Wasserstelle'] }), photo('o', { tags: ['Löwe'] })]
  for (const id of 'uvwx') zoo.push(photo(id))
  for (const id of 'efg') zoo.push(photo(id, { tags: ['Elefant'], country: 'Namibia' }))
  for (const q of ['Löwe', 'löwen', 'Löwin', 'Der Löwe auf dem Felsen']) assert.equal(text(q, [...'ulvmwexnofg'], zoo), 'lmnouvw', `${q}: Schluss beim ersten Elefanten`)
  assert.equal(text('Löwe', [...'ulmnvowxefg'], zoo), 'lmnou', 'Schluss, sobald drei Viertel der Löwen da sind')
  assert.equal(text('Löwe', [...'uvelmnowxfg'], zoo), 'lmno', 'die Bildsuche versteht das Wort nicht: nur die Stichworte')
  assert.equal(text('Löwe', null, zoo), 'lmno')
  assert.equal(text('Löwe am Wasser', [...'uvnelmo'], zoo), 'nuv')
  assert.equal(text('Löwe Namibia', [...'umlvnoe'], zoo), 'm', 'Fotos ohne Stichworte müssen im gesuchten Land liegen')
  assert.equal(text('Namibia', [...'uefgmv'], zoo), 'efgm', 'ein Land braucht keine Ähnlichkeit')
  const order = [...'ulvmwexnofg']
  assert.deepEqual([of(zoo, 'Löwe', order).guess, of(zoo, 'Tränke', order).guess, of(zoo, 'Tränke', null).guess], [false, true, false])
  const many = [...Array(50)].map((_, i) => photo(String(i), { tags: ['Elefant'] }))
  assert.equal(of(many, 'Tränke', many.map((p) => p.id)).photos.length, 12)
})
