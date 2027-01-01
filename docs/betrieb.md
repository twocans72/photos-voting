# Betrieb

Stand: 31.12.2026 (Videos in den Alben).

## Aufbau

- Next.js 16 (App Router), SQLite über `better-sqlite3`, Bilder aus Immich über einen Proxy (`/api/proxy/...`).
- Die Auswahl der Alben läuft weiterhin über Immich und den Admin (`/admin`): sichtbar schalten, Reihenfolge, Verlosung.

## Albumnamen und Texte

- In Immich heissen die Alben für die Website intern `photos_…` (z.B. `photos_island`). Der Name ist nur noch Arbeitsname; er erscheint nirgends öffentlich.
- Was die Website zeigt, steht im Admin auf der Detailseite des Albums: Titel und Beschreibung, je Deutsch und Englisch (`title_de`, `title_en`, `description_de`, `description_en`). Der Sync überschreibt sie nie. Fehlt Englisch, zeigt die Website Deutsch; die Sammelmail richtet sich nach der Sprache des Kontos.
- Sichtbar schalten geht erst mit deutschem Titel, sonst würde der Arbeitsname öffentlich.
- Die Admin-Liste filtert standardmässig auf «`photos_…` und sichtbare»; «Nur sichtbare» und «Alle» stehen daneben. Der Filter wird im Browser gemerkt, Sortieren per Ziehen geht auch gefiltert.
- Beim Umbau am 14.12.2026 haben alle bestehenden Alben ihren damaligen Immich-Namen und ihre Beschreibung als deutsche Fassung übernommen.
- Fehlt ein Album beim Sync in Immich, wird es gelöscht, wenn niemand es bewertet oder als Favorit hat. Sonst bekommt es `gone_at`, ist öffentlich weg und erscheint im Admin nur unter «Alle» mit «Nicht mehr in Immich». Liefert Immich gar keine Alben, wird nichts gelöscht.
- Zwei Alben zusammenlegen: `node scripts/merge-album.js <quelle> <ziel>` zeigt, was geschähe, `--apply` führt es aus (vorher die Datenbank sichern). Texte, Stimmen, Favoriten, Verlosung und Reihenfolge gehen ans Ziel, die Bilder der Quelle bekommen dort «+ Öffentlich», der Rest des Ziels bleibt, wie er ist. Fehlende Bilder kommen in Immich ins Zielalbum. Die Quelle wird nur ausgeschaltet, ihr alter Link führt zum Ziel (`album_moved`), und es geht keine Mail raus.
- Schema und Migrationen: `scripts/migrate.js`, läuft bei jedem Containerstart.

## Gruppen und Rechte

Wer was sieht, entscheidet allein `src/lib/access.ts`. Jede Abfrage, die Bilder, Zahlen oder Titelbilder an Besucher gibt, geht über `assetSql()`; neue Seiten und Endpunkte ebenso.

- **Zwei Schalter:** «Sichtbar» (`albums.is_visible`) veröffentlicht ein Album überhaupt, die Gruppen (`album_groups`) legen fest, für wen. Sichtbar ohne Gruppe heisst: nur der Admin.
- **Standardgruppe** (`groups.is_default`, Admin, Gruppen): Sie kommt in jedes bestehende und neue Album und darf dort beitragen (`src/lib/defaults.ts`). Eingetragen wird jedes Album genau einmal (`album_defaults`); wer sie danach in einem Album abwählt, bekommt sie dort nicht wieder. Abschalten lässt bestehende Alben, wie sie sind.
- **«Öffentlich»** ist eine feste Gruppe (`groups.is_public = 1`) und meint alle, auch ohne Konto.
- **Ausnahmen** hängen am Bild. «Zusätzlich sichtbar für» (`asset_groups`) und «Nicht sichtbar für» (`asset_hidden`) speichern nur die Abweichung (`asset_access.extra = 1`): Das Bild folgt sonst weiter dem Album, auch wenn dessen Gruppen später ändern. Bei «Nur ich» und bei Beiträgen (`extra = 0`) gelten allein die `asset_groups`, ohne Eintrag dort sieht es nur der Admin. Ausgenommen wird die Gruppe, nicht die Person: Wer auch in einer anderen berechtigten Gruppe ist, sieht das Bild weiterhin, und was öffentlich ist, sehen alle. Ausnahmen gelten in jedem Album, in dem das Bild liegt. Ein Album erscheint auch bei Leuten, für die nur ein einzelnes Bild darin frei ist.
- **Mitglieder** (`group_members`) hängen an der E-Mail-Adresse, nicht am Konto; man kann sie vor der ersten Anmeldung eintragen. Dabei geht keine Mail hinaus. Der Einladungslink (`/beitreten?t=…`) nimmt auf, wer sich anmeldet.
- **Admin** ist die Anmeldung unter `/admin`, nicht dein Konto. In diesem Browser siehst du auf der Website alles und kannst unten links «Ansehen als» wählen. Dein Konto auf anderen Geräten sieht nur, was seine Gruppen dürfen; trag dich dort selbst ein.
- **Bilder** gibt der Proxy nur an Leute, die sie sehen dürfen, und nur für den eigenen Browser-Speicher (`private`, ein Tag). Wer ein Bild schon geladen hatte, kann es nach einem Entzug bis zu einem Tag lang noch im Browser haben. Titelbilder in Mails tragen einen signierten Link (60 Tage, nur dieses Vorschaubild); er hängt an `NEXTAUTH_SECRET`.
- **Name am Foto:** zuerst der Name aus `asset_credits` (im Admin von Hand gesetzt, bei Beiträgen der des Kontos), dann der Benutzer, dem das Bild in Immich gehört (dort «Geteilt von», `asset_meta.owner`), sonst `settings.photographer`. Ein neuer Name in Immich kommt innert eines Tages an, bei neuen Bildern innert 10 Minuten. Beiträge gehören in Immich alle «Gäste», dieser Name erscheint nie.
- **Umstellung:** Beim ersten Start wurden alle sichtbaren Alben «Öffentlich» (`settings.groups_v1`).

## Suche

`/suche` filtert über alle Alben, die jemand sehen darf. `/api/search` liefert genau diese Bilder mit ihren Werten (`src/lib/search.ts`), gefiltert und gezählt wird im Browser (`src/lib/searchFilter.ts`). So können auch die Trefferzahlen nichts über verborgene Bilder verraten. Die Filter stehen in der Adresse; wer den Link bekommt, sieht seine eigenen Treffer.

- **Regeln** wie im Photoflow-Viewer: Kategorien mit UND, innerhalb einer Kategorie ODER, bei Stichworten und Personen UND. Die Zahl an einem Wert sagt, was er brächte.
- **Bilddaten** (`asset_meta`, `src/lib/meta.ts`) liest der Takt aus Immich, ein Aufruf pro Bild: neue und geänderte gleich, die übrigen einmal am Tag, weil Stichworte und Namen das Änderungsdatum in Immich nicht berühren. Neue Fotos erscheinen deshalb bis zu 10 Minuten später in der Suche, neue Stichworte und Namen bis zu einem Tag. Die Tabelle ist wegwerfbar: `DELETE FROM asset_meta` liest beim nächsten Takt alles neu. Es genügt das Recht `asset.read`.
- **Admin:** Er sucht über alle Alben, die `IMMICH_API_KEY` sieht, auch die ausgeschalteten («nicht online»), und kann sie öffnen, ausser er schaut die Website als Gruppe an. Der Takt liest darum alle Alben ein. Ob jemand ein ausgeschaltetes Album sieht, entscheidet allein `openSql()` in `src/lib/access.ts`.
- **Personen** (Namen aus Immich, ohne die dort ausgeblendeten) sehen nur Mitglieder von Gruppen mit `groups.can_people` (Admin, Gruppen), nur bei Bildern, die sie über eine solche Gruppe sehen, und nie die Öffentlichkeit. Stichworte, die gleich heissen wie eine Person oder unter «Personen/…» stehen, bleiben ohne dieses Recht ebenfalls weg.
- **Freitext** (`POST /api/search`) fragt die Bildsuche von Immich (`/api/search/smart`, Recht `asset.read`), eingegrenzt auf die Alben, die der Betrachter sieht (oder davon die gewählten), und gibt die 60 ähnlichsten erlaubten Fotos zurück. Immich ordnet nur und nennt keine Ähnlichkeit; was davon ein Treffer ist, entscheidet `byText()` im Browser. Immer dabei sind Fotos, bei denen die gesuchten Wörter in Stichwort, Ort, Land, Reise, Kamera oder Name stehen. Dazu kommen ähnliche Fotos ohne Stichworte, aber nur vor dem ersten Foto mit unpassenden Stichworten und nur, bis drei Viertel der sicheren Treffer gefunden sind. Ist kein Wort bekannt, zeigt die Seite die 12 ähnlichsten und sagt das. Gemessen am 28.12.2026 über alle Alben: «Löwe» 19 sichere und 9 ergänzte, davon 9 richtig; «Elefant» 47 und 14, davon 12 richtig. Echte Treffer ohne Stichwort weiter hinten fehlen, dagegen helfen nur mehr Stichworte in Immich. Fällt sie aus, bleiben die wörtlichen Treffer. Grenze: 30 Suchen pro Minute und Anschluss.
- **Bereinigt** wird beim Ausliefern (`src/lib/search.ts`): die Brennweite am Objektivnamen (`XCD 35-100E@35`) und die Importvermerke `googlephotos…` unter den Stichworten.
- **Land und Ort** sind für alle sichtbar, die das Bild sehen, Koordinaten nie. Bei Beiträgen speichert die Suche weder Ort noch Stichworte.

## Timeline

`/timeline` zeigt dem Admin alle Fotos und Videos aus Immich nach Aufnahmedatum, auch solche ohne Album; ohne Archiv, gesperrten Ordner und Papierkorb. Alle anderen bekommen weder den Menüpunkt noch die Bilder, auch der Admin nicht, solange er als Gruppe schaut (`getViewer().all`).

- **Daten** kommen beim Scrollen monatsweise direkt aus Immich (`/api/timeline/buckets` und `/bucket`, Recht `asset.read`), die Website speichert nichts davon. Videos gehen über `/api/admin/video`.
- **Auswählen** wie in Immich: Häkchen am Foto (am Handy lange drücken), Umschalttaste für einen Bereich, Datum für den Tag, Häkchen am Monat für den Monat.
- **Papierkorb** löscht nie endgültig (`force: false`); nach der Frist von Immich sind die Bilder weg, bis dahin lassen sie sich dort zurückholen. Aus den Alben der Website verschwinden sie beim nächsten Abgleich.
- **Zu Album** geht in jedes Album, das die Website kennt; bei jedem steht, wer es sieht. Neue Bilder in einem sichtbaren Album kommen in die nächste Sammelmail. Videos ebenso.
- **Aus Album entfernen:** im Album mit dem Pfeil-Symbol in der Auswahlleiste (nur Admin, mit «Rückgängig»), in der Timeline im selben Fenster wie «Zu Album», im Admin auf der Albumseite bei den ausgewählten Bildern. Das Bild bleibt in Immich. Beiträge lassen sich so nicht entfernen, nur löschen.
- **Einrichten, einmalig:** In Immich unter dem Benutzer des Betreibers einen Schlüssel nur mit `asset.delete`, `albumAsset.create` und `albumAsset.delete` erstellen, als `IMMICH_EDIT_API_KEY` in die `.env`. In `docker-compose.yml` muss er an den Container durchgereicht werden.
- **Admin-Anmeldung:** Nach 10 falschen Passwörtern in 15 Minuten ist der Anschluss so lange gesperrt.

## Videos

Videos stehen in Alben, Suche und Favoriten zwischen den Fotos, mit denselben Rechten (`assetSql()`). Antippen öffnet und spielt sie ab, ein Klick ins Bild pausiert. Bewerten lassen sie sich nicht, nur als Favorit merken (Vorgabe Renzo, 31.12.2026); das Herz setzt darum bei Videos keine Stimme, und für die Verlosung zählen sie nicht. Auswählen und herunterladen lassen sie sich, sobald sie abspielbar sind; vorher nimmt man sie in der Timeline aus einem Album. Logik: `src/lib/videos.ts`, Auslieferung `/api/video/<id>`.

- **Nie das Original:** Immich gibt seine Webfassung heraus, und wenn es keine gibt, das Original samt Aufnahmeort. Die Website vergleicht darum bei jedem Abruf die Dateigrösse mit der des Originals und verweigert dieses.
- **Eigene Kopie:** Ist das Original schon H.264, legt der Takt mit ffmpeg eine Kopie nur mit Bild und Ton an, ohne Neuberechnung, im Ordner `videos` neben der Datenbank. Der Ordner ist wegwerfbar, Fehlendes entsteht beim nächsten Takt neu. Er braucht etwa so viel Platz wie diese Originale.
- **Stand** (`asset_video.state`): `new` ungeprüft, `immich` Webfassung, `copy` eigene Kopie, `waiting` wartet auf Immich, weil das Original (z.B. HEVC) nicht in jedem Browser läuft. Bei `new` und `waiting` steht «wird noch vorbereitet». Auch H.264 über 1080p wartet auf Immich. Bleibt ein Video auf `waiting`, in Immich beim Video «Kodierte Videos aktualisieren» wählen.
- **Mails:** Videos, die ein Album schon enthielt, als die Website sie kennenlernte, lösen keine Mail aus (`albums.videos_seen`).
- **Freitext:** Die Bildsuche von Immich ordnet nur Fotos. Videos findet der Freitext über Stichwort, Ort, Reise und Kamera.
- **Lokal** braucht es `ffmpeg` und `ffprobe` im Pfad, sonst bleiben Videos ohne Webfassung auf `new`. Auch `npm test` braucht sie.

## Beitragen

Mitglieder laden im Album über «Fotos und Videos hinzufügen» hoch, wenn ihre Gruppe es darf (Admin, Album, «Wer darf Fotos und Videos beitragen?», `album_groups.can_contribute`). Logik: `src/lib/contributions.ts`.

- **Einrichten, einmalig:** In Immich einen Benutzer «Gäste» anlegen, als dieser anmelden und einen API-Schlüssel mit den Rechten `user.read`, `asset.upload`, `asset.delete` und `albumAsset.create` erstellen. Er kommt als `IMMICH_UPLOAD_API_KEY` in die `.env`; ohne ihn bleibt das Hochladen aus.
- **Album teilen:** Beim Einschalten teilt die App das Album in Immich mit «Gäste» als Bearbeiter. Dafür braucht `IMMICH_API_KEY` das Recht `albumUser.create`; fehlt es, das Album in Immich von Hand teilen.
- **Sichtbarkeit** wählt die Person vor dem Hochladen: Ihre eigenen Gruppen am Album sehen den Beitrag immer (setzt der Server), dazu kann sie die anderen Gruppen am Album wählen und immer «Öffentlich». Ein öffentlicher Beitrag macht ein eingeschaltetes Album für alle sichtbar, mit nur diesem Foto. «Nur ich» gibt es nur noch an älteren Beiträgen. Die Wahl steht immer als Ausnahme am Bild (`asset_access`) und wird geschrieben, bevor das Bild im Immich-Album liegt. Der Admin sieht alles.
- **Wem ein Beitrag gehört,** steht nur in `contributions`. Bilder von «Gäste» ohne Eintrag dort (z.B. nach dem Zurückspielen einer alten `voting.db`) sieht nur der Admin.
- **Löschen** legt die Datei in den Papierkorb von «Gäste» und nimmt Stimmen und Favoriten mit. Bilder des Betreibers löscht die Website nie.
- **Grenzen:** JPEG, HEIC, PNG bis 50 MB, 500 Bilder pro Person und Tag. Ein vorgeschalteter Proxy muss Anfragen dieser Grösse durchlassen.
- **Videos** (`src/lib/videoUploads.ts`, Tabelle `video_uploads`): MP4 und MOV bis 2 GB, 20 GB pro Person und Tag. Der Browser schickt Stücke von 10 MB, sie sammeln sich im Ordner `uploads` neben der Datenbank. Nach einem Unterbruch geht es beim letzten Stück weiter, auch nach neuem Laden der Seite, wenn die Person dieselbe Datei nochmals wählt. Ist die Datei vollständig und laut ffprobe ein Video, geht sie im Hintergrund an Immich; scheitert das, versucht es jeder Takt wieder, höchstens eine Woche. Danach gilt der Abschnitt «Videos». Abgebrochenes löscht der Takt nach 24 Stunden. Der Ordner enthält Originale samt Aufnahmeort, nichts daraus wird ausgeliefert.
- **Vorschau:** Immich rechnet sie erst nach dem Hochladen; bis dahin versucht der Browser es einige Male erneut.

## Herunterladen

Pro Gruppe einschaltbar (Admin, Gruppen, `groups.can_download`), nie für «Öffentlich». `IMMICH_API_KEY` braucht dafür `asset.download`. Eigene Beiträge kann jede Person herunterladen. `src/lib/strip.ts` entfernt Standort, Kameradaten und Kommentare, ohne das Bild neu zu rechnen; von HEIC und anderen Formaten gibt es das JPEG aus Immich. Mehrere Bilder lädt der Browser nacheinander als einzelne Dateien (`src/components/Downloads.tsx`, zwei gleichzeitig); beim ersten Mal fragt er, ob die Website mehrere Dateien laden darf. In Alben und Suche wählt das Häkchen oben links, am Handy der Knopf «Auswählen»; beides sieht nur, wer herunterladen darf. Der Admin lädt so auch aus der Timeline. Eine Datei, die sich nicht bereinigen lässt, geht nicht hinaus.

Von Videos gibt es dieselbe Fassung wie beim Abspielen, also höchstens 1080p ohne Aufnahmeort, nie das Original, auch nicht für die eigene Person oder den Admin. Der Browser lädt sie selbst und nicht über die Seite, weil sie fürs Handy zu gross wären; die Warteschlange fragt vorher mit `?check` nach und zählt den Start. Next streicht bei solchen Antworten die `Content-Length`, darum zeigt der Browser keine Prozente. In der Timeline geht es nur bei Videos, die in einem Album liegen: Von den anderen hat die Website keine bereinigte Fassung.

## Tests

`npm test` baut die App und prüft die Rechte gegen ein nachgestelltes Immich und eine leere Datenbank im Temp-Ordner. Wer an Rechten, Abfragen für Besucher oder der Sammelmail etwas ändert, lässt sie laufen und ergänzt sie.

## Umgebungsvariablen

| Variable | Zweck |
|---|---|
| `IMMICH_URL`, `IMMICH_API_KEY` | Zugriff auf Immich |
| `IMMICH_UPLOAD_API_KEY` | Schlüssel des Immich-Benutzers «Gäste» für Beiträge; leer = Hochladen aus |
| `IMMICH_EDIT_API_KEY` | Schlüssel des Betreibers für Papierkorb, «Zu Album» und «Aus Album entfernen»; leer = nur ansehen |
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

Jedes Konto bekommt nur, was es sehen darf; wer nichts Neues sieht, bekommt keine Mail. Ein sichtbares Album ohne Gruppe wartet mit der Ankündigung, und die Ruhezeit beginnt mit jeder Änderung an seinen Gruppen neu. Was schon gemeldet ist und erst später für eine Gruppe freigegeben wird, löst keine Mail mehr aus.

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
  npm install better-sqlite3@13 --no-save
  ```

  Danach `git checkout package-lock.json`. Im Container (Node 22) wird Version 9 normal gebaut.
- `.env.development.local` (nicht eingecheckt) überschreibt für die Entwicklung `IMMICH_URL` (Tailscale-Adresse der NAS), `DATABASE_PATH=./data/dev.db`, `NEXTAUTH_URL=http://localhost:3000` und leert `SMTP_HOST`, damit Anmelde-Links im Log statt im Postfach landen.
