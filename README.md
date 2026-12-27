<img src="public/brand/wordmark.svg" alt="Rulla" width="260">

Smart Home lokal steuern: im Browser, im Terminal oder in eigenen Worten. Rulla verbindet Home Assistant, Homebridge, Philips Hue und Shelly in einer Oberfläche. Es gibt keine Cloud, kein Konto und keine Fremdpakete.

![Startseite: Kombi vor roter Holzwand, darunter Lampen, Heizung und Rollladen im Wohnzimmer](docs/bilder/zuhause.jpg)

## Installieren

```sh
brew install Julianhockeyfan/rulla/rulla
brew services start rulla
```

Dann <http://127.0.0.1:4663> öffnen. Beim ersten Start siehst du ein Beispielhaus. Es verschwindet, sobald du unter **Anschlüsse** dein erstes System verbindest.

Ohne Homebrew, mit Node ab Version 20: `node bin/rulla.js serve --open`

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

## Entwickeln

`npm test` führt alle Tests aus. Die Schnittstelle steht in [docs/API.md](docs/API.md), die Gestaltung in [docs/MARKE.md](docs/MARKE.md).
