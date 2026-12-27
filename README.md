<img src="public/brand/wordmark.svg" alt="Rulla" width="260">

Smart Home lokal steuern: auf dem Sensus-Display im Volvo, im Browser, im Terminal oder in eigenen Worten. Rulla verbindet Home Assistant, Homebridge, Philips Hue und Shelly in einer Oberfläche. Es gibt keine Rulla-Cloud, kein Rulla-Konto und keine Fremdpakete. Auf Wunsch schickt es auch Befehle an deine Alexa.

![Startseite: Kombi vor roter Holzwand, darunter Lampen, Heizung und Rollladen im Wohnzimmer](docs/bilder/zuhause.jpg)

## Im Volvo (Sensus)

<img src="docs/bilder/sensus-zuhause.jpg" alt="Rulla im Vollbild auf dem Sensus-Display: Szenen, Räume und Lampen" width="280"> <img src="docs/bilder/sensus-start.jpg" alt="Rulla als Kachel auf dem Startbildschirm des Autos mit vier Szenen" width="280">

> **Noch nicht in einem Auto getestet.** Die App lief bisher nur in einem Emulator und am PC. Inoffizielle Software kann das Display dauerhaft beschädigen. Du installierst sie auf eigenes Risiko.

Du brauchst ein Sensus-System IHU 3.2 mit installiertem [Homebrew](https://github.com/aaayd/SPAppstore) und zu Hause einen Rechner, auf dem der Rulla-Server läuft.

1. **Server zu Hause** installieren, siehe unten. Danach fürs Heimnetz öffnen und neu starten:
   ```sh
   rulla config host 0.0.0.0
   ```
   Fragt Windows nach der Firewall, erlaube private Netzwerke. Gib dem Rechner im Router eine feste Adresse.
2. **App im Auto:** In Homebrew unter **Repositories**, **Add repository** `Julianhockeyfan/homebrew-rulla` eintragen und Rulla installieren.
3. **Verbinden:** USB-Stick in den Rechner stecken und den Zugang daraufschreiben, unter Windows zum Beispiel:
   ```sh
   rulla auto E:\
   ```
   Stick ins Auto stecken und Rulla öffnen. Danach die Datei `Rulla/settings.txt` vom Stick löschen, sie enthält den Schlüssel.

Das Auto muss im selben WLAN sein wie der Server, also zum Beispiel in der Einfahrt stehen. Von unterwegs geht es nicht.

- **Nur im Stand:** Meldet das Auto, dass es fährt, ist die Bedienung gesperrt. Solange es noch nichts gemeldet hat, fragt Rulla nach.
- **Eigener Schlüssel:** Das Auto kann schalten, heizen, Rollläden und Tore bewegen, abschließen und Szenen starten. Aufschließen kann es nicht, auch nicht über eine Szene. `rulla auto aus` sperrt den Zugang sofort.
- **Kein Hintergrunddienst:** Die App läuft nur, wenn du sie öffnest.

Startet etwas nicht, steht der Grund im Protokoll unter `\HDD3\homebrew\logs\Rulla\view.log`. Die App liegt in [sensus/](sensus) und steht dort unter der GPL 3.0, siehe [Herkunft](sensus/THIRD-PARTY.md).

## Server installieren

Windows, mit [Node](https://nodejs.org) ab Version 20:

```sh
npm install -g https://github.com/Julianhockeyfan/homebrew-rulla/releases/latest/download/rulla.tgz
rulla serve --open
```

macOS und Linux, mit Homebrew:

```sh
brew install Julianhockeyfan/rulla/rulla
brew services start rulla
```

Dann <http://127.0.0.1:4663> öffnen. Beim ersten Start siehst du ein Beispielhaus. Es verschwindet, sobald du unter **Anschlüsse** dein erstes System verbindest.

Direkt aus dem Quelltext: `node bin/rulla.js serve --open`

## Ansichten

![Abläufe, Szenen und ein Vorschlag, den Rulla gemacht hat](docs/bilder/ablaeufe.jpg)

<img src="docs/bilder/handy-start.jpg" alt="Startseite auf dem Handy, dunkle Ansicht" width="280"> <img src="docs/bilder/handy-geraete.jpg" alt="Geräte im Wohnzimmer auf dem Handy, dunkle Ansicht" width="280">

## Im Terminal

```sh
rulla status
rulla devices
rulla set "Deckenlicht" on=true brightness=40
rulla scene Filmabend
rulla ask "Mach das Licht in der Küche aus"
```

## Was es kann

- **Eigene Worte:** Befehle und Fragen auf Deutsch und einfache auf Englisch, ausgewertet auf deinem Rechner.
- **Abläufe:** nach Uhrzeit, Sonnenstand oder Gerätemeldung, auf Wunsch nur in einem Zeitfenster.
- **Vorschläge:** Schaltest du etwas an mehreren Tagen zur gleichen Zeit, schlägt Rulla einen Ablauf vor.
- **Szenen:** den aktuellen Zustand festhalten und später wieder einstellen.

## Alexa

Rulla kann einem Echo Sätze schicken, als hättest du sie gesagt. So erreichst du auch Geräte, die nur Alexa kennt, im Browser wie im Auto.

1. **Anschlüsse**, **System anschließen**, **Alexa** wählen und dort bei Amazon anmelden.
2. Amazon zeigt danach eine leere Seite oder einen Fehler. Kopiere die ganze Adresse dieser Seite und füge sie in Rulla ein.
3. Mit **Neuer Alexa-Befehl** auf der Startseite einen Satz und einen Namen festlegen. Der Knopf erscheint auch im Auto und lässt sich in Abläufen verwenden.

- **Inoffiziell:** Amazon bietet dafür keine Schnittstelle an. Rulla nutzt den Weg der Alexa-App, das kann jederzeit aufhören zu funktionieren. Mit einem echten Amazon-Konto wurde es noch nicht getestet.
- **Zugang:** Dein Passwort gibst du nur bei Amazon ein. Rulla speichert einen Schlüssel zu deinem Alexa-Konto in `config.json` auf dem Server. **Trennen** meldet Rulla bei Amazon wieder ab.
- **Keine Rückmeldung:** Rulla weiß, dass der Satz angekommen ist, aber nicht, was Alexa daraus macht.
- **Türen:** Sätze wie „öffne die Haustür“ gehen vom Auto aus nicht. Heißt eine Alexa-Routine zum Beispiel „Feierabend“ und schließt auf, kann Rulla das nicht erkennen. Lege dafür keinen Knopf an.
- Bisher nur für Konten bei amazon.de.

## Vom Handy aus

```sh
rulla config host 0.0.0.0
brew services restart rulla
rulla key
```

Der letzte Befehl zeigt die Adresse mit Zugangsschlüssel. Mit `rulla config host 127.0.0.1` und einem Neustart ist Rulla wieder nur auf diesem Rechner erreichbar. Die Verbindung ist unverschlüsselt, nutze sie nur im eigenen Netz und gib den Port nicht im Router frei.

## Grenzen

- Shelly-Geräte mit Passwort, Homebridge mit Zwei-Faktor-Anmeldung und selbst signierte HTTPS-Zertifikate werden nicht unterstützt.
- Rollläden brauchen eine Kalibrierung, um Zwischenstellungen anzufahren. Ganz auf und ganz zu geht immer.

## Neue Version veröffentlichen

1. Version in `package.json` erhöhen und nach `main` schieben.
2. Wenn die Tests grün sind: `git tag v1.2.3 && git push origin v1.2.3`, passend zur Version.

Der Release-Workflow testet, packt, veröffentlicht und trägt Adresse und Prüfsumme in die Formel ein.

Für die Sensus-App zusätzlich `Version` und `VersionName` in `sensus/app.conf` erhöhen, `python sensus/build.py release` ausführen und das Ergebnis einchecken. Homebrew im Auto liest `spappstore.json` vom Zweig `main`.

## Entwickeln

`npm test` führt alle Tests des Servers aus. Für die Sensus-App: `pip install ziglang PySide6-Essentials unicorn`, dann `python sensus/tests/run.py`. Die Schnittstelle steht in [docs/API.md](docs/API.md), die Gestaltung in [docs/MARKE.md](docs/MARKE.md).
