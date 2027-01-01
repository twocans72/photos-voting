// Startet die gebaute App gegen ein nachgestelltes Immich, einen kleinen
// SMTP-Empfänger und eine frische Datenbank im Temp-Ordner. Nie echte Daten.
import { spawn, spawnSync } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const ROOT = path.resolve(import.meta.dirname, '..')

export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

export const OWNER = uuid(700)
export const GUEST = uuid(701)

/**
 * Nachgestelltes Immich mit zwei Benutzern: Der Schlüssel «test» gehört dem Betreiber,
 * «gast» dem Benutzer für Beiträge. `im.guest` hält dessen Dateien, `im.log` die Aufrufe,
 * `im.timeline` je Monat die Bilder der Timeline ([{ id, ratio, video, at, offset }]), auch solche ohne Album,
 * `im.films` je Video, was /video/playback herausgibt,
 * `im.meta` je Bild abweichende Angaben (exifInfo, tags, people, updatedAt, localDateTime).
 */
function fakeImmich(albums) {
  const im = { guest: new Map(), shared: new Set(), originals: new Map(), meta: new Map(), films: new Map(), timeline: {}, log: [], failAdd: false, next: 5000 }
  const trashed = (id) => im.guest.get(id)?.trashed
  const describe = (id, i) => {
    const date = new Date(Date.UTC(2026, 5, 1, 12, i)).toISOString()
    const { exifInfo, ...rest } = im.meta.get(id) || {}
    return {
      id,
      ownerId: im.guest.has(id) ? GUEST : OWNER,
      owner: im.guest.has(id) ? { name: 'Gäste' } : null,
      type: 'IMAGE',
      originalFileName: `IMG_${i}.jpg`,
      fileCreatedAt: date,
      localDateTime: date,
      updatedAt: '2026-06-02T00:00:00.000Z',
      width: i % 3 ? 1500 : 1000,
      height: i % 3 ? 1000 : 1500,
      tags: [],
      people: [],
      ...rest,
      exifInfo: { make: 'Hasselblad', model: 'X2D II 100C', latitude: 78.2, longitude: 15.6, ...exifInfo },
    }
  }
  im.server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      const raw = Buffer.concat(chunks)
      const body = raw.toString()
      const guest = req.headers['x-api-key'] === 'gast'
      const edit = req.headers['x-api-key'] === 'edit' // darf nur Papierkorb und Alben
      if (req.method !== 'GET') im.log.push(`${guest ? 'gast' : edit ? 'edit' : 'test'} ${req.method} ${req.url}`)
      const refuse = (status) => {
        res.statusCode = status
        res.end('{}')
      }
      const json = (d) => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(d))
      }
      if (req.url === '/api/users/me') return json({ id: guest ? GUEST : OWNER })
      let hit = req.url.match(/^\/api\/albums\/([0-9a-f-]+)\/(users|assets)$/)
      if (hit && req.method === 'PUT') {
        const album = albums.find((a) => a.id === hit[1])
        if (hit[2] === 'users') {
          if (guest || im.failShare) return refuse(400)
          im.shared.add(album.id)
          return json({})
        }
        if (im.failAdd) return refuse(500)
        if (!guest && !edit) return refuse(403)
        if (guest && !im.shared.has(album.id)) return refuse(400)
        return json(JSON.parse(body).ids.map((id) => {
          if (album.assets.includes(id)) return { id, success: false, error: 'duplicate' }
          album.assets.push(id)
          return { id, success: true }
        }))
      }
      if (hit && hit[2] === 'assets' && req.method === 'DELETE') {
        if (!edit) return refuse(403)
        const album = albums.find((a) => a.id === hit[1])
        return json(JSON.parse(body).ids.map((id) => {
          if (!album.assets.includes(id)) return { id, success: false, error: 'not_found' }
          album.assets.splice(album.assets.indexOf(id), 1)
          return { id, success: true }
        }))
      }
      if (req.url === '/api/assets' && req.method === 'POST') {
        if (!guest) return refuse(403)
        if (im.failUpload) return refuse(500)
        const form = await new Response(raw, { headers: { 'content-type': req.headers['content-type'] } }).formData()
        const data = Buffer.from(await form.get('assetData').arrayBuffer())
        for (const [id, a] of im.guest) if (a.data.equals(data)) return json({ id, status: 'duplicate' })
        const id = uuid(im.next++)
        im.guest.set(id, { data, name: form.get('filename'), date: form.get('fileCreatedAt'), trashed: false })
        if (/\.(mp4|mov)$/.test(form.get('filename'))) {
          im.meta.set(id, { type: 'VIDEO', duration: 1000, exifInfo: { fileSizeInByte: data.length } })
          im.films.set(id, data)
        }
        res.statusCode = 201
        return json({ id, status: 'created' })
      }
      if (req.url === '/api/assets' && req.method === 'DELETE') {
        const { ids, force } = JSON.parse(body)
        if (edit) {
          if (im.failTrash) return refuse(403)
          im.trash = { ids, force }
          return refuse(204)
        }
        if (!guest || force || !ids.every((id) => im.guest.has(id))) return refuse(400)
        for (const id of ids) im.guest.get(id).trashed = true
        return refuse(204)
      }
      if (req.url === '/api/trash/restore/assets') {
        if (edit) {
          im.restored = JSON.parse(body).ids
          return json({ count: im.restored.length })
        }
        for (const id of JSON.parse(body).ids) im.guest.get(id).trashed = false
        return json({ count: 1 })
      }
      hit = req.url.match(/^\/api\/assets\/([0-9a-f-]+)\/original$/)
      if (hit) {
        const file = im.guest.get(hit[1])?.data || im.originals.get(hit[1])
        if (!file) return refuse(404)
        res.setHeader('content-type', file[0] === 0xff ? 'image/jpeg' : file[0] === 0x89 ? 'image/png' : 'image/heic')
        return res.end(file)
      }
      hit = req.url.match(/^\/api\/assets\/([0-9a-f-]+)$/)
      if (hit && req.method === 'GET') {
        const loose = Object.values(im.timeline).flat().some((p) => p.id === hit[1])
        if ((!loose && !albums.some((a) => a.assets.includes(hit[1]))) || trashed(hit[1])) return refuse(400)
        im.reads = (im.reads || 0) + 1
        return json(describe(hit[1], Number(hit[1].slice(-6))))
      }
      if (req.url.startsWith('/api/timeline/')) {
        const url = new URL(req.url, 'http://immich')
        im.timelineQuery = Object.fromEntries(url.searchParams)
        if (im.failTimeline) return refuse(500)
        if (url.pathname.endsWith('/buckets')) return json(Object.entries(im.timeline).map(([timeBucket, list]) => ({ timeBucket, count: list.length })))
        const list = im.timeline[url.searchParams.get('timeBucket')] || []
        return json({ id: list.map((p) => p.id), ratio: list.map((p) => p.ratio || 1.5), isImage: list.map((p) => !p.video), fileCreatedAt: list.map((p) => p.at), localOffsetHours: list.map((p) => p.offset || 0) })
      }
      hit = req.url.match(/^\/api\/assets\/([0-9a-f-]+)\/video\/playback$/)
      if (hit) {
        const film = im.films.get(hit[1]) || Buffer.from('0123456789')
        const [, from, to = film.length - 1] = req.headers.range?.match(/^bytes=(\d+)-(\d+)?$/) || []
        res.setHeader('content-type', 'video/mp4')
        res.setHeader('accept-ranges', 'bytes')
        if (!from) return res.end(film)
        res.statusCode = 206
        res.setHeader('content-range', `bytes ${from}-${to}/${film.length}`)
        return res.end(film.subarray(Number(from), Number(to) + 1))
      }
      if (req.url === '/api/albums') {
        return json(albums.map((a) => ({ id: a.id, albumName: a.name, description: '', assetCount: a.assets.length, albumThumbnailAssetId: a.cover })))
      }
      if (req.url === '/api/search/smart') {
        if (im.failSmart) return refuse(500)
        const q = JSON.parse(body)
        im.smart = q
        const inside = albums.filter((a) => q.filter.albumIds.any.includes(a.id)).flatMap((a) => a.assets)
        // Rangfolge nach ID, das kleinste zuerst: Immich liefert immer alle, nie «keine Treffer»
        const items = [...new Set(inside)].filter((id) => !trashed(id)).sort().map((id, i) => describe(id, i))
        return json({ assets: { items, nextPage: null } })
      }
      if (req.url === '/api/search/metadata') {
        const album = albums.find((a) => a.id === JSON.parse(body).albumIds[0])
        const items = album.assets.filter((id) => !trashed(id)).map((id, i) => ({ ...describe(id, i), tags: undefined, people: [] }))
        return json({ assets: { items, nextPage: null } })
      }
      const m = req.url.match(/^\/api\/assets\/([0-9a-f-]+)\/thumbnail/)
      if (m && im.jpeg && /size=(fullsize|preview)/.test(req.url)) {
        res.setHeader('content-type', 'image/jpeg')
        return res.end(im.jpeg)
      }
      if (m) {
        const hue = (Number(m[1].slice(-6)) * 47) % 360
        res.setHeader('content-type', 'image/svg+xml')
        return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="hsl(${hue} 45% 45%)"/><text x="30" y="370" font-size="60" fill="#fff">${Number(m[1].slice(-6))}</text></svg>`)
      }
      res.statusCode = 404
      res.end()
    })
  })
  return im
}

function fakeSmtp(mails) {
  return net.createServer((s) => {
    let data = null
    let to = ''
    let buf = ''
    s.write('220 test\r\n')
    s.on('error', () => {})
    s.on('data', (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (data !== null) {
          if (line === '.') {
            mails.push({ to, raw: data.replace(/=\r\n/g, '').replace(/=3D/g, '=') })
            data = null
            s.write('250 ok\r\n')
          } else data += line + '\r\n'
        } else if (/^RCPT TO/i.test(line)) {
          to = line.match(/<([^>]+)>/)[1]
          s.write('250 ok\r\n')
        } else if (/^DATA/i.test(line)) {
          data = ''
          s.write('354 go\r\n')
        } else if (/^QUIT/i.test(line)) s.end('221 bye\r\n')
        else s.write('250 ok\r\n')
      }
    })
  })
}

/** Ein Besucher mit eigenen Cookies. */
export class Client {
  constructor(base) {
    this.base = base
    this.cookies = {}
  }
  async req(url, method = 'GET', body) {
    const r = await fetch(this.base + url, {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    for (const c of r.headers.getSetCookie()) {
      const [k, v] = c.split(';')[0].split('=')
      if (v) this.cookies[k] = v
      else delete this.cookies[k]
    }
    const text = await r.text()
    let data = null
    try {
      data = JSON.parse(text)
    } catch {}
    return { status: r.status, data, headers: r.headers }
  }
  /** Schickt eine Datei als Inhalt der Anfrage. */
  async upload(url, file) {
    const r = await fetch(this.base + url, { method: 'POST', headers: { cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ') }, body: file })
    return { status: r.status, data: await r.json().catch(() => null) }
  }
  async file(url) {
    const r = await fetch(this.base + url, { headers: { cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } })
    return { status: r.status, headers: r.headers, data: Buffer.from(await r.arrayBuffer()) }
  }
}

export async function startApp(albums, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-voting-'))
  const file = path.join(dir, 'test.db')
  const mails = []
  const immich = fakeImmich(albums)
  const smtp = fakeSmtp(mails)
  const immichPort = await listen(immich.server)
  const smtpPort = await listen(smtp)
  const probe = net.createServer()
  const port = await listen(probe)
  await new Promise((r) => probe.close(r))

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    DATABASE_PATH: file,
    IMMICH_URL: `http://127.0.0.1:${immichPort}`,
    IMMICH_API_KEY: 'test',
    IMMICH_UPLOAD_API_KEY: 'gast',
    IMMICH_EDIT_API_KEY: 'edit',
    NEXTAUTH_SECRET: 'test-secret',
    NEXTAUTH_URL: `http://127.0.0.1:${port}`,
    ADMIN_PASSWORD: 'admin-test',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtpPort),
    SMTP_USER: '',
    NEXT_TELEMETRY_DISABLED: '1',
    ...extraEnv,
  }
  const migrate = () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/migrate.js')], { env, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(r.stderr)
  }
  migrate()
  const db = new Database(file)
  db.pragma('foreign_keys = ON')

  const base = `http://127.0.0.1:${port}`
  let log = ''
  const server = spawn(process.execPath, [path.join(ROOT, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)], { cwd: ROOT, env })
  server.stdout.on('data', (d) => (log += d))
  server.stderr.on('data', (d) => (log += d))
  for (let i = 0; ; i++) {
    if (await fetch(base + '/api/auth/me').then((r) => r.ok, () => false)) break
    if (i > 100) throw new Error('App startet nicht:\n' + log)
    await new Promise((r) => setTimeout(r, 200))
  }

  return {
    base,
    db,
    dir,
    mails,
    immich,
    migrate,
    /** Führt ein Skript des Projekts aus; nicht synchron, weil es das nachgestellte Immich hier im Prozess braucht. */
    script: (name, args) =>
      new Promise((resolve) => {
        const p = spawn(process.execPath, [path.join(ROOT, name), ...args], { env })
        let out = ''
        p.stdout.on('data', (d) => (out += d))
        p.stderr.on('data', (d) => (out += d))
        p.once('close', (code) => resolve({ code, out }))
      }),
    log: () => log,
    tick: async () => (await fetch(base + '/api/cron/tick', { method: 'POST', headers: { 'x-cron-key': 'test-secret' } })).json(),
    async admin() {
      const c = new Client(base)
      const r = await c.req('/api/admin/login', 'POST', { username: 'admin', password: 'admin-test' })
      if (r.status !== 200) throw new Error('Admin-Login')
      return c
    },
    /** Meldet eine Adresse über den Link aus der Mail an. */
    async login(email) {
      const c = new Client(base)
      const before = mails.length
      await c.req('/api/auth/request', 'POST', { email })
      const mail = mails.slice(before).find((m) => m.to === email)
      const token = mail.raw.match(/token=([a-f0-9]{64})/)[1]
      const r = await c.req('/api/auth/verify', 'POST', { token })
      if (r.status !== 200) throw new Error('Login')
      return c
    },
    async stop() {
      server.kill()
      await new Promise((r) => server.once('exit', r))
      db.close()
      immich.server.close()
      smtp.close()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}
