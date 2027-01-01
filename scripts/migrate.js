const Database = require('better-sqlite3')
const path = require('path')
const fs = require('fs')

const dbPath = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'voting.db')
const dbDir = path.dirname(dbPath)

if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true })
}

const db = new Database(dbPath)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
  CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    immich_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT,
    asset_count INTEGER DEFAULT 0,
    cover_asset_id TEXT,
    is_visible INTEGER DEFAULT 0,
    voting_enabled INTEGER DEFAULT 0,
    voting_start DATETIME,
    voting_end DATETIME,
    lottery_enabled INTEGER DEFAULT 0,
    lottery_drawn INTEGER DEFAULT 0,
    lottery_winner_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS votes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    session_token TEXT NOT NULL,
    rank1_asset_id TEXT NOT NULL,
    rank2_asset_id TEXT,
    rank3_asset_id TEXT,
    email TEXT,
    name TEXT,
    ip_hash TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(album_id, session_token)
  );
  CREATE TABLE IF NOT EXISTS lottery_participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    vote_id INTEGER NOT NULL REFERENCES votes(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    name TEXT,
    is_winner INTEGER DEFAULT 0,
    notified INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(album_id, email)
  );
  CREATE TABLE IF NOT EXISTS admin_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`)

// Migration: add sort_order column if missing
try {
  const col = db.prepare("SELECT name FROM pragma_table_info('albums') WHERE name='sort_order'").get()
  if (!col) {
    db.exec(`ALTER TABLE albums ADD COLUMN sort_order INTEGER DEFAULT 0`)
    // Initialize sort_order based on current created_at order
    db.exec(`
      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY created_at ASC) - 1 AS rn
        FROM albums
      )
      UPDATE albums SET sort_order = (SELECT rn FROM ranked WHERE ranked.id = albums.id)
    `)
    console.log('✅ Migrated albums: added sort_order column')
  }
} catch(e) {
  console.log('Migration sort_order skipped:', e.message)
}

// Migration: fix expires_at column if it's still TEXT type
try {
  const col = db.prepare("SELECT type FROM pragma_table_info('admin_sessions') WHERE name='expires_at'").get()
  if (col && col.type !== 'INTEGER') {
    db.exec(`
      DROP TABLE IF EXISTS admin_sessions_old;
      ALTER TABLE admin_sessions RENAME TO admin_sessions_old;
      CREATE TABLE admin_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      DROP TABLE admin_sessions_old;
    `)
    console.log('✅ Migrated admin_sessions.expires_at to INTEGER')
  }
} catch(e) {
  console.log('Migration check skipped:', e.message)
}

// ── Umbau 2026-11: Konten, 4-Stufen-Stimmen, Favoriten, Benachrichtigungen ──
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    lang TEXT NOT NULL DEFAULT 'de',
    notify INTEGER NOT NULL DEFAULT 1,
    unsub_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_login INTEGER
  );
  CREATE TABLE IF NOT EXISTS login_tokens (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    lang TEXT,
    next TEXT,
    ip_hash TEXT,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ratings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    visitor TEXT,
    value INTEGER NOT NULL CHECK (value BETWEEN 1 AND 4),
    ip_hash TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ratings_user ON ratings(asset_id, user_id) WHERE user_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS ratings_visitor ON ratings(asset_id, visitor) WHERE user_id IS NULL;
  CREATE INDEX IF NOT EXISTS ratings_album ON ratings(album_id);
  CREATE TABLE IF NOT EXISTS favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, asset_id)
  );
  CREATE TABLE IF NOT EXISTS album_assets (
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    first_seen INTEGER NOT NULL,
    notified INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (album_id, asset_id)
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`)

function hasColumn(table, name) {
  return !!db.prepare(`SELECT name FROM pragma_table_info('${table}') WHERE name = ?`).get(name)
}

// announced: Album wurde schon per Mail angekündigt (oder war beim Umbau schon da).
if (!hasColumn('albums', 'announced')) {
  db.exec(`ALTER TABLE albums ADD COLUMN announced INTEGER DEFAULT 0`)
  db.exec(`UPDATE albums SET announced = 1 WHERE is_visible = 1`)
  console.log('✅ Migrated albums: added announced column')
}
// visible_at: Zeitpunkt, an dem das Album sichtbar geschaltet wurde (ms).
if (!hasColumn('albums', 'visible_at')) {
  db.exec(`ALTER TABLE albums ADD COLUMN visible_at INTEGER`)
  console.log('✅ Migrated albums: added visible_at column')
}

// lottery_end: letzter Tag der Verlosung (JJJJ-MM-TT) oder NULL für «ohne Datum».
if (!hasColumn('albums', 'lottery_end')) {
  db.exec(`ALTER TABLE albums ADD COLUMN lottery_end TEXT`)
  console.log('✅ Migrated albums: added lottery_end column')
}

// Öffentliche Texte DE/EN, im Admin gepflegt. title/description bleiben der
// Immich-Stand (dort heissen Alben intern z.B. photos_island). Bestehende Alben
// übernehmen ihren bisherigen Immich-Text als deutsche Fassung.
if (!hasColumn('albums', 'title_de')) {
  db.exec(`
    ALTER TABLE albums ADD COLUMN title_de TEXT;
    ALTER TABLE albums ADD COLUMN title_en TEXT;
    ALTER TABLE albums ADD COLUMN description_de TEXT;
    ALTER TABLE albums ADD COLUMN description_en TEXT;
    UPDATE albums SET title_de = title, description_de = description;
  `)
  console.log('✅ Migrated albums: added title_de/title_en/description_de/description_en')
}

// gone_at: Album fehlt seit diesem Zeitpunkt in Immich (ms). Leere Alben räumt
// der Sync weg; solche mit Stimmen oder Favoriten bleiben ausgeblendet liegen.
if (!hasColumn('albums', 'gone_at')) {
  db.exec(`ALTER TABLE albums ADD COLUMN gone_at INTEGER`)
  console.log('✅ Migrated albums: added gone_at column')
}

// Einmalig beim Umbau: Das Bewerten ist neu in jedem Album offen. Die alten
// Zeitfenster gehörten zum Top-3-Wettbewerb und würden das neue Voting sperren.
if (!db.prepare(`SELECT value FROM settings WHERE key = 'ratings_v1'`).get()) {
  db.exec(`UPDATE albums SET voting_enabled = 1, voting_start = NULL, voting_end = NULL`)
  db.prepare(`INSERT INTO settings (key, value) VALUES ('ratings_v1', ?)`).run(String(Date.now()))
  console.log('✅ Ratings v1: voting opened for all albums, old time windows cleared')
}

// ── Gruppen und Rechte (2026-12) ──
// Das Album gibt die Gruppen vor (album_groups). Steht ein Bild in asset_access,
// gelten stattdessen nur seine eigenen Gruppen (asset_groups); ohne Gruppe sieht
// es nur der Admin. Mit extra = 1 gilt das Album weiter, und nur die Abweichung steht
// am Bild: asset_groups sehen es zusätzlich, asset_hidden sehen es nicht über das
// Album. Mitglieder hängen an der E-Mail-Adresse, damit man sie vor der ersten
// Anmeldung eintragen kann.
db.exec(`
  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_public INTEGER NOT NULL DEFAULT 0,
    invite_token TEXT UNIQUE,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS groups_public ON groups(is_public) WHERE is_public = 1;
  CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    via TEXT NOT NULL DEFAULT 'admin',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, email)
  );
  CREATE INDEX IF NOT EXISTS group_members_email ON group_members(email);
  CREATE TABLE IF NOT EXISTS album_groups (
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    can_contribute INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (album_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS asset_access (
    asset_id TEXT PRIMARY KEY,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS asset_groups (
    asset_id TEXT NOT NULL REFERENCES asset_access(asset_id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (asset_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS asset_hidden (
    asset_id TEXT NOT NULL REFERENCES asset_access(asset_id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (asset_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS asset_credits (
    asset_id TEXT PRIMARY KEY,
    name TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS album_assets_asset ON album_assets(asset_id);
  CREATE INDEX IF NOT EXISTS ratings_asset ON ratings(asset_id);
`)

// Einmalig: Was heute sichtbar ist, bleibt für alle sichtbar. Alben, die später
// sichtbar geschaltet werden, brauchen ausdrücklich eine Gruppe.
if (!db.prepare(`SELECT value FROM settings WHERE key = 'groups_v1'`).get()) {
  db.transaction(() => {
    db.prepare(`INSERT INTO groups (name, is_public, created_at) VALUES ('Öffentlich', 1, ?)`).run(Date.now())
    db.exec(`INSERT INTO album_groups (album_id, group_id) SELECT a.id, g.id FROM albums a, groups g WHERE a.is_visible = 1 AND g.is_public = 1`)
    db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('photographer', 'Renzo')`).run()
    db.prepare(`INSERT INTO settings (key, value) VALUES ('groups_v1', ?)`).run(String(Date.now()))
  })()
  console.log('✅ Groups v1: visible albums assigned to the public group')
}

// ── Beiträge (2026-12) ──
// contributions: wer ein Bild über die Website hochgeladen hat. Die Datei liegt
// in Immich beim Benutzer «Gäste». user_id ist leer, wenn das Konto gelöscht ist.
db.exec(`
  CREATE TABLE IF NOT EXISTS contributions (
    asset_id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS contributions_user ON contributions(user_id);
`)
// name: so steht die Person an ihren Fotos; erst beim ersten Hochladen gefragt.
if (!hasColumn('users', 'name')) {
  db.exec(`ALTER TABLE users ADD COLUMN name TEXT`)
  console.log('✅ Migrated users: added name column')
}
if (!hasColumn('groups', 'can_download')) {
  db.exec(`ALTER TABLE groups ADD COLUMN can_download INTEGER NOT NULL DEFAULT 0`)
  console.log('✅ Migrated groups: added can_download column')
}

// ── Suche (2026-12) ──
// asset_meta: was die Suche über ein Bild weiss, aus Immich gelesen (src/lib/meta.ts).
// Wegwerfbar: Fehlt eine Zeile, liest der Takt sie neu. Bei Beiträgen bleiben Ort und
// Stichworte leer. tags und people sind JSON-Listen.
db.exec(`
  CREATE TABLE IF NOT EXISTS asset_meta (
    asset_id TEXT PRIMARY KEY,
    updated_at TEXT NOT NULL,
    read_at INTEGER NOT NULL,
    name TEXT NOT NULL,
    date TEXT NOT NULL,
    day TEXT NOT NULL,
    w INTEGER NOT NULL,
    h INTEGER NOT NULL,
    camera TEXT,
    lens TEXT,
    focal REAL,
    f REAL,
    exp TEXT,
    iso INTEGER,
    country TEXT,
    place TEXT,
    tags TEXT NOT NULL,
    people TEXT NOT NULL
  );
`)
// can_people: Die Gruppe darf nach Personen suchen und sieht dort deren Namen.
if (!hasColumn('groups', 'can_people')) {
  db.exec(`ALTER TABLE groups ADD COLUMN can_people INTEGER NOT NULL DEFAULT 0`)
  console.log('✅ Migrated groups: added can_people column')
}
// extra = 1: Das Bild folgt dem Album, mit Abweichungen, statt es zu ersetzen.
if (!hasColumn('asset_access', 'extra')) {
  db.exec(`ALTER TABLE asset_access ADD COLUMN extra INTEGER NOT NULL DEFAULT 0`)
  console.log('✅ Migrated asset_access: added extra column')
}
// is_default: Die Gruppe kommt in jedes Album und darf dort beitragen (src/lib/defaults.ts).
// album_defaults merkt sich, wo das schon geschehen ist.
if (!hasColumn('groups', 'is_default')) {
  db.exec(`ALTER TABLE groups ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0`)
  console.log('✅ Migrated groups: added is_default column')
}
db.exec(`
  CREATE TABLE IF NOT EXISTS album_defaults (
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (album_id, group_id)
  );
`)

// album_moved: Album ist in einem anderen aufgegangen (scripts/merge-album.js), alte Links
// führen dorthin. Eigene Tabelle, weil der Abgleich das alte Album löscht, sobald es in Immich fehlt.
db.exec(`
  CREATE TABLE IF NOT EXISTS album_moved (
    old_id INTEGER PRIMARY KEY,
    new_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE
  );
`)
// cover_fallback: Titelbild für alle, die das Titelbild aus Immich nicht sehen dürfen.
if (!hasColumn('albums', 'cover_fallback')) {
  db.exec(`ALTER TABLE albums ADD COLUMN cover_fallback TEXT`)
  console.log('✅ Migrated albums: added cover_fallback column')
}

// ── Videos (2026-12) ──
// asset_video: welche Bilder der Alben Videos sind und woher sie abgespielt werden
// (src/lib/videos.ts). Wegwerfbar wie die Kopien im Ordner «videos» neben der Datenbank.
// duration in Millisekunden, size = Grösse des Originals in Bytes.
db.exec(`
  CREATE TABLE IF NOT EXISTS asset_video (
    asset_id TEXT PRIMARY KEY,
    duration INTEGER,
    size INTEGER,
    state TEXT NOT NULL DEFAULT 'new'
  );
`)
// videos_seen = 0: Die Videos dieses Albums sind noch nicht erfasst; die vorhandenen lösen keine Mail aus.
if (!hasColumn('albums', 'videos_seen')) {
  db.exec(`ALTER TABLE albums ADD COLUMN videos_seen INTEGER NOT NULL DEFAULT 0`)
  console.log('✅ Migrated albums: added videos_seen column')
}

// video_uploads: Videos auf dem Weg zu Immich (src/lib/videoUploads.ts). Die Stücke liegen im
// Ordner «uploads» neben der Datenbank; wie viel da ist, sagt die Grösse der Datei.
// state: receiving, queued, done, failed. Fertige Einträge bleiben für die Tagesgrenze einen Tag stehen.
db.exec(`
  CREATE TABLE IF NOT EXISTS video_uploads (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    date INTEGER NOT NULL,
    group_ids TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'receiving',
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS video_uploads_user ON video_uploads(user_id);
`)

// owner: Name des Benutzers, dem das Bild in Immich gehört. Der nächste Takt liest dafür alle Bilder neu.
if (!hasColumn('asset_meta', 'owner')) {
  db.exec(`ALTER TABLE asset_meta ADD COLUMN owner TEXT; UPDATE asset_meta SET read_at = 0`)
  console.log('✅ Migrated asset_meta: added owner column')
}

console.log('✅ Database migrated:', dbPath)
db.close()
