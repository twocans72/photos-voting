# Betrieb

Stand: 18.11.2026 (Umbau auf Wand, Konten und Benachrichtigungen).

## Aufbau

- Next.js 14 (App Router), SQLite über `better-sqlite3`, Bilder aus Immich über einen Proxy (`/api/proxy/...`).
- Die Auswahl der Alben läuft weiterhin über Immich und den Admin (`/admin`): sichtbar schalten, Reihenfolge, Verlosung.

## Albumnamen und Texte

- In Immich heissen die Alben für die Website intern `photos_…` (z.B. `photos_island`). Der Name ist nur noch Arbeitsname; er erscheint nirgends öffentlich.
- Was die Website zeigt, steht im Admin auf der Detailseite des Albums: Titel und Beschreibung, je Deutsch und Englisch (`title_de`, `title_en`, `description_de`, `description_en`). Der Sync überschreibt sie nie. Fehlt Englisch, zeigt die Website Deutsch; die Sammelmail richtet sich nach der Sprache des Kontos.
- Sichtbar schalten geht erst mit deutschem Titel, sonst würde der Arbeitsname öffentlich.
- Die Admin-Liste filtert standardmässig auf «`photos_…` und sichtbare»; «Nur sichtbare» und «Alle» stehen daneben. Der Filter wird im Browser gemerkt, Sortieren per Ziehen geht auch gefiltert.
- Beim Umbau am 14.12.2026 haben alle bestehenden Alben ihren damaligen Immich-Namen und ihre Beschreibung als deutsche Fassung übernommen.
- Fehlt ein Album beim Sync in Immich, wird es gelöscht, wenn niemand es bewertet oder als Favorit hat. Sonst bekommt es `gone_at`, ist öffentlich weg und erscheint im Admin nur unter «Alle» mit «Nicht mehr in Immich». Liefert Immich gar keine Alben, wird nichts gelöscht.
- Schema und Migrationen: `scripts/migrate.js`, läuft bei jedem Containerstart.

## Umgebungsvariablen

| Variable | Zweck |
|---|---|
| `IMMICH_URL`, `IMMICH_API_KEY` | Zugriff auf Immich |
| `NEXTAUTH_SECRET` | Salz für IP-Hashes und Schlüssel für den internen Takt-Endpunkt |
| `NEXTAUTH_URL` | Öffentliche Adresse; steht in allen Links der Mails |
| `ADMIN_PASSWORD` | Admin-Login |
| `DATABASE_PATH` | Pfad der SQLite-Datei |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Versand der Anmelde-Links und Sammelmails. Ohne `SMTP_HOST` werden Mails nur ins Log geschrieben. |

Die SMTP-Variablen müssen in `docker-compose.yml` an den Container durchgereicht werden (seit dem Umbau der Fall).

Zwei Stolpersteine auf der NAS (beide am 18.11.2026 behoben):

- **Port:** Von der NAS aus ist Port 587 nicht erreichbar, Port 465 schon. In der `.env` der NAS steht deshalb `SMTP_PORT=465`.
- **Dollarzeichen im Passwort:** Docker Compose ersetzt `$...` in doppelt angeführten `.env`-Werten. Das SMTP-Passwort steht deshalb in einfachen Anführungszeichen.

## Hintergrund-Takt

`scripts/worker.js` läuft im Container neben dem Server und ruft alle 10 Minuten `POST /api/cron/tick` auf. Der Takt (`src/lib/sync.ts`):

1. gleicht die Albumliste mit Immich ab,
2. hält pro sichtbarem Album fest, welche Bilder es enthält (`album_assets`),
3. verschickt die Sammelmail, wenn es Neues gibt, seit 60 Minuten nichts mehr dazukam und die letzte Sammelmail mindestens 20 Stunden her ist.

Neu ist ein Album, das sichtbar geschaltet wurde und noch nie angekündigt war (`albums.announced = 0`). Neue Bilder sind Einträge in `album_assets` mit `notified = 0`. Der erste Stand eines Albums gilt als Ausgangslage und löst keine Mail aus.

## Stimmen, Favoriten, Konten

- Stimmen: `ratings`, Wert 1–4 (Na ja, Ganz gut, Gefällt mir, Sackstark). Mit Konto eine Stimme pro Bild und Konto, ohne Konto eine pro Bild und Geräte-Cookie (`vid`).
- Beim Anmelden wandern die anonymen Stimmen des Geräts ins Konto.
- Favoriten: `favorites`, nur mit Konto. Ein Herz auf einem unbewerteten Bild setzt «Sackstark».
- Anmeldung ohne Passwort: `login_tokens` (Einmal-Link, 30 Minuten), Sitzung in `user_sessions` (Cookie `sid`, 180 Tage).
- Verlosung: teilnahmeberechtigt ist, wer angemeldet mindestens ein Bild des Albums bewertet hat. Alle Stimmen zählen, egal von wann. Öffentlich sichtbar und ziehbar ist sie erst ab 5 Teilnehmern. Optionales Enddatum (`albums.lottery_end`, der Tag zählt noch dazu); ist es vorbei und es sind weniger als 5, verlängert der Hintergrund-Job um je einen Monat. Logik: `src/lib/lottery.ts`.
- Die alten Top-3-Stimmen (`votes`, `lottery_participants`) bleiben in der Datenbank, werden aber nicht mehr angezeigt.

## Lokal entwickeln

- `better-sqlite3` 9 hat keine fertigen Binärpakete für aktuelle Node-Versionen unter Windows. Lokal deshalb ohne Build installieren und das Binärpaket einer neueren Version nachziehen, ohne `package.json` zu ändern:

  ```powershell
  npm install --ignore-scripts
  npm install better-sqlite3@13 @types/nodemailer --no-save
  ```

  Danach `git checkout package-lock.json`. Im Container (Node 20) wird Version 9 normal gebaut.
- `.env.development.local` (nicht eingecheckt) überschreibt für die Entwicklung `IMMICH_URL` (Tailscale-Adresse der NAS), `DATABASE_PATH=./data/dev.db`, `NEXTAUTH_URL=http://localhost:3000` und leert `SMTP_HOST`, damit Anmelde-Links im Log statt im Postfach landen.
