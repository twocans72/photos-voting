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

function fakeImmich(albums) {
  return http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const json = (d) => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(d))
      }
      if (req.url === '/api/albums') {
        return json(albums.map((a) => ({ id: a.id, albumName: a.name, description: '', assetCount: a.assets.length, albumThumbnailAssetId: a.cover })))
      }
      if (req.url === '/api/search/metadata') {
        const album = albums.find((a) => a.id === JSON.parse(body).albumIds[0])
        const items = album.assets.map((id, i) => ({
          id,
          type: 'IMAGE',
          originalFileName: `IMG_${i}.jpg`,
          fileCreatedAt: new Date(Date.UTC(2026, 5, 1, 12, i)).toISOString(),
          width: i % 3 ? 1500 : 1000,
          height: i % 3 ? 1000 : 1500,
          exifInfo: { make: 'Hasselblad', model: 'X2D II 100C', latitude: 78.2, longitude: 15.6 },
        }))
        return json({ assets: { items, nextPage: null } })
      }
      const m = req.url.match(/^\/api\/assets\/([0-9a-f-]+)\/thumbnail/)
      if (m) {
        const hue = (Number(m[1].slice(-6)) * 47) % 360
        res.setHeader('content-type', 'image/svg+xml')
        return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="hsl(${hue} 45% 45%)"/><text x="30" y="370" font-size="60" fill="#fff">${Number(m[1].slice(-6))}</text></svg>`)
      }
      res.statusCode = 404
      res.end()
    })
  })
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
}

export async function startApp(albums) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-voting-'))
  const file = path.join(dir, 'test.db')
  const mails = []
  const immich = fakeImmich(albums)
  const smtp = fakeSmtp(mails)
  const immichPort = await listen(immich)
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
    NEXTAUTH_SECRET: 'test-secret',
    NEXTAUTH_URL: `http://127.0.0.1:${port}`,
    ADMIN_PASSWORD: 'admin-test',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtpPort),
    SMTP_USER: '',
    NEXT_TELEMETRY_DISABLED: '1',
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
    mails,
    migrate,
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
      immich.close()
      smtp.close()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}
