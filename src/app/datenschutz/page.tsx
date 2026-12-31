'use client'

import { useLang } from '@/lib/LanguageContext'
import { SiteFooter, SiteHeader } from '@/components/ui'

// ENTWURF vom 18.11.2026 – von Renzo gegenzulesen, bevor er als verbindlich gilt.
export default function PrivacyPage() {
  const { lang } = useLang()
  return (
    <>
      <SiteHeader />
      <main className="page">
        {lang === 'de' ? (
          <>
            <h1 className="display">Datenschutz</h1>
            <p>Diese Seite ist ein privates Projekt von Renzo Peduzzi. Sie zeigt Fotoalben und lässt dich Bilder bewerten. Es gibt keine Werbung, kein Tracking und keine Analyse-Dienste.</p>

            <h2>Ohne Konto</h2>
            <p>
              Öffentliche Alben kannst du ansehen und bewerten, ohne dich anzumelden. Wenn du ein Bild bewertest, setzt die Seite ein Cookie mit einer zufälligen Kennung auf deinem Gerät. Damit erkennt sie
              deine Stimmen wieder und zählt jede nur einmal. Zum Schutz vor Missbrauch wird zu jeder Stimme ein gekürzter, nicht umkehrbarer Hash deiner IP-Adresse gespeichert.
            </p>

            <h2>Mit Konto</h2>
            <p>Für ein Konto brauchst du nur eine E-Mail-Adresse. Ein Passwort gibt es nicht: Du bekommst jedes Mal einen Link zum Anmelden. Gespeichert werden:</p>
            <ul>
              <li>deine E-Mail-Adresse,</li>
              <li>deine Stimmen und deine Favoriten,</li>
              <li>die gewählte Sprache und ob du Benachrichtigungen möchtest,</li>
              <li>zu welchen Gruppen du gehörst (davon hängt ab, welche Alben und Bilder du siehst),</li>
              <li>ein Cookie, das dich angemeldet hält.</li>
            </ul>
            <p>Deine Stimmen fliessen anonym in die «Wand aller» ein. Deine Favoriten, deine Gruppen und deine E-Mail-Adresse sieht ausser dem Betreiber niemand.</p>
            <p>Der Betreiber kann deine Adresse schon vor deiner ersten Anmeldung in eine Gruppe eintragen, damit du nach dem Anmelden gleich die richtigen Alben siehst. An jedem Foto steht der Name der Person, die es gemacht hat.</p>

            <h2>Suche</h2>
            <p>
              Die Suche filtert nach Reise, Zeit, Kamera, Stichwort sowie Land und Ort, jeweils nur unter den Fotos, die du sehen darfst. Land und Ort gibt es nur bei Fotos des Betreibers, nie bei
              hochgeladenen. Der Server erkennt Gesichter auf den Fotos, und der Betreiber kann ihnen Namen geben. Diese Namen sehen nur Mitglieder von Gruppen, denen er es ausdrücklich erlaubt.
              Eine Suche nach Bildinhalten rechnet der eigene Server, dein Suchtext geht an keinen fremden Dienst und wird nicht gespeichert.
            </p>

            <h2>Eigene Fotos und Videos hochladen</h2>
            <p>
              In manchen Alben können Mitglieder einer Gruppe Fotos und Videos beitragen; was hier über Fotos steht, gilt auch für Videos. Du legst bei jedem Foto fest, wer es sieht, und kannst das später ändern oder das Foto löschen. Der Betreiber sieht alle
              Fotos, auch die mit «Nur ich». An deinen Fotos steht der Name, den du angibst.
            </p>
            <p>
              Gespeichert wird die Originaldatei mit allem, was die Kamera hineingeschrieben hat, oft auch dem Aufnahmeort. Die Seite zeigt den Ort nie an. Hat eine Gruppe das Recht zum
              Herunterladen, bekommen ihre Mitglieder die Fotos, die für sie freigegeben sind, in voller Grösse, aber ohne Ort und Kameradaten. Gelöschte Fotos verschwinden sofort von der Seite und
              liegen danach noch einige Zeit im Papierkorb des Servers. Videos gibt es nur in einer Fassung ohne Ort, zum Ansehen und Herunterladen. Bricht das Hochladen eines Videos ab, löscht der Server den Rest nach
              einem Tag.
            </p>

            <h2>E-Mails</h2>
            <p>
              Du bekommst Anmelde-Links und, wenn eingeschaltet, höchstens eine Sammelmail pro Tag über neue Bilder und Alben. Jede Benachrichtigung enthält einen Link zum Abbestellen. Die
              Mails werden über einen E-Mail-Anbieter verschickt, der dafür deine Adresse verarbeitet.
            </p>

            <h2>Verlosungen</h2>
            <p>Läuft in einem Album eine Verlosung, nimmt teil, wer angemeldet mindestens ein Bild dieses Albums bewertet. Die Gewinnerin oder der Gewinner wird per E-Mail kontaktiert.</p>

            <h2>Löschen</h2>
            <p>Im Konto kannst du dein Konto jederzeit löschen. Damit verschwinden deine E-Mail-Adresse, deine Stimmen, deine Favoriten und deine Gruppenzugehörigkeit. Bei hochgeladenen Fotos wählst du, ob sie mitgelöscht werden; Fotos, die nur du siehst, werden immer gelöscht. Stimmen ohne Konto hängen nur am Cookie deines Geräts.</p>

            <h2>Speicherort</h2>
            <p>Die Daten liegen auf einem privaten Server des Betreibers und werden nicht an Dritte weitergegeben.</p>
          </>
        ) : (
          <>
            <h1 className="display">Privacy</h1>
            <p>This site is a private project by Renzo Peduzzi. It shows photo albums and lets you rate pictures. There is no advertising, no tracking and no analytics.</p>

            <h2>Without an account</h2>
            <p>
              You can view and rate public albums without signing in. When you rate a photo, the site sets a cookie with a random identifier on your device. This lets it recognise your votes and
              count each one only once. To prevent abuse, a truncated, irreversible hash of your IP address is stored with each vote.
            </p>

            <h2>With an account</h2>
            <p>An account only needs an email address. There is no password: you receive a sign-in link each time. The site stores:</p>
            <ul>
              <li>your email address,</li>
              <li>your votes and your favourites,</li>
              <li>your chosen language and whether you want notifications,</li>
              <li>which groups you belong to (this decides which albums and photos you can see),</li>
              <li>a cookie that keeps you signed in.</li>
            </ul>
            <p>Your votes feed anonymously into &quot;Everyone&apos;s wall&quot;. Nobody but the operator can see your favourites, your groups or your email address.</p>
            <p>The operator may add your address to a group before you first sign in, so that you see the right albums straight away. Every photo shows the name of the person who took it.</p>

            <h2>Search</h2>
            <p>
              Search filters by trip, date, camera, keyword, country and place, always only among the photos you are allowed to see. Country and place exist only for the operator&apos;s photos, never
              for uploaded ones. The server detects faces in photos, and the operator can name them. Only members of groups that the operator has explicitly allowed can see these names. Searches
              for image content run on the operator&apos;s own server: your text is not sent to any outside service and is not stored.
            </p>

            <h2>Uploading your own photos and videos</h2>
            <p>
              In some albums, members of a group can add photos and videos; what is said about photos here also applies to videos. You decide who can see each photo, and you can change that later or delete the photo. The operator can see all photos, including those
              set to &quot;Only me&quot;. Your photos show the name you enter.
            </p>
            <p>
              The original file is stored with everything the camera wrote into it, often including the location. The site never shows the location. If a group is allowed to download, its members get
              the photos shared with them in full size, but without location and camera data. Deleted photos disappear from the site immediately and stay in the server&apos;s bin for some time.
              Videos are only available in a version without the location, for watching and downloading. If a video upload is interrupted, the server deletes the partial file after a day.
            </p>

            <h2>Emails</h2>
            <p>
              You receive sign-in links and, if switched on, at most one digest per day about new photos and albums. Every notification contains an unsubscribe link. Emails are sent through an
              email provider that processes your address for this purpose.
            </p>

            <h2>Prize draws</h2>
            <p>If an album runs a prize draw, anyone who is signed in and rates at least one photo of that album takes part. The winner is contacted by email.</p>

            <h2>Deletion</h2>
            <p>You can delete your account at any time on the account page. This removes your email address, your votes, your favourites and your group memberships. For photos you uploaded, you choose whether they are deleted too; photos only you can see are always deleted. Votes without an account are tied only to your device&apos;s cookie.</p>

            <h2>Where the data lives</h2>
            <p>The data is stored on a private server run by the operator and is not shared with third parties.</p>
          </>
        )}
      </main>
      <SiteFooter />
    </>
  )
}
