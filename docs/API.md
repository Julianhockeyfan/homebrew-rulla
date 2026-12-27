# Rulla API

Lokale HTTP-API, Standard `http://127.0.0.1:4663`. JSON rein, JSON raus.
Fehler: passender HTTP-Status und `{"error":{"code":"...","message":"deutscher Satz"}}`.

## Datenmodell

```
Device     { id, source, name, room, type, caps[], state{}, online, pending? }
```

| type | state | caps |
|---|---|---|
| light | on, brightness? (0-100), temp? (Kelvin 2200-6500) | brightness, temp |
| switch | on, power? (Watt) | power |
| climate | target, current, mode ("heat"/"off") | |
| cover | position (0 zu, 100 offen) | |
| lock | locked (null = unbekannt oder verklemmt) | |
| sensor | kind (temperature/humidity/motion/contact/power), value, unit | |

`pending` gibt es nur bei `lock` und `cover`: der angeforderte, vom Gerät noch nicht bestätigte Teil des
Zustands, z. B. `{ "locked": true }`. `state` bleibt so lange der gemeldete Ist-Zustand. `pending` entfällt,
sobald das Gerät den Wert meldet, bei einem Fehler oder nach 60 s.

`id` ist `<sourceId>:<geräteId>`, in URLs immer `encodeURIComponent`.

```
Scene      { id, name, icon, actions: [{ id: deviceId, patch }], say?, echo? }
             icon: sun | moon | film | door | cup | spark
Automation { id, name, enabled, trigger, window?, actions[], lastRun }
  trigger  { type:"time", at:"07:00", days:[1..7] }            1 = Montag
           { type:"sun", event:"sunrise"|"sunset", offset:Minuten }
           { type:"state", device, key, op:"eq"|"gt"|"lt", value }
  window   { after:"18:00", before:"23:00" }  darf über Mitternacht gehen
  actions  { type:"device", id, patch } | { type:"scene", id }
Suggestion { id, title, reason, automation }
Source     { id, type, label, url, status:"ok"|"connecting"|"error", error?, deviceCount }
Activity   { at: ISO, text, origin: "user"|"command"|"automation"|"scene"|"device" }
State      { version, home:{ name, lat, lon, sunrise, sunset }, demo, devices, scenes,
             automations, suggestions, sources, activity (neueste zuerst, max 50) }
```

Zugangsdaten verlassen den Server nie, auch nicht maskiert.

## Endpunkte

| Methode | Pfad | Body | Antwort |
|---|---|---|---|
| GET | /api/state | | State |
| GET | /api/events | | SSE, siehe unten |
| GET | /api/health | | { ok, version } |
| POST | /api/devices/:id/set | patch | { device } |
| PATCH | /api/devices/:id | { name?, room? } | { device } |
| POST | /api/command | { text } | { ok, reply, actions } |
| POST | /api/scenes | { name, icon, actions } | { scene } |
| DELETE | /api/scenes/:id | | { ok } |
| POST | /api/scenes/:id/run | | { ok, failed: [deviceId], error? } |
| POST | /api/automations | Automation ohne id | { automation } |
| PUT | /api/automations/:id | Automation, auch teilweise | { automation } |
| DELETE | /api/automations/:id | | { ok } |
| POST | /api/automations/:id/run | | { ok, failed } |
| POST | /api/suggestions/:id/accept | | { automation } |
| DELETE | /api/suggestions/:id | | { ok } |
| POST | /api/sources | { type, url, token? , username?, password? } | { source } |
| POST | /api/sources/alexa/begin | | { url }: Anmeldeseite von Amazon |
| POST | /api/sources/alexa/finish | { address } | { source } mit `echoes: [{ id, name, online }]` |
| DELETE | /api/sources/:id | | { ok } |
| POST | /api/sources/hue/pair | { url } | { source }, 409 `link_button` wenn der Knopf nicht gedrückt ist |
| PATCH | /api/settings | { homeName?, lat?, lon?, demo? } | { home, demo } |

`say` ist ein Satz für Alexa, `echo` die Kennung des Echos. Eine Szene braucht `actions`, `say` oder beides. Misslingt der Satz,
enthält `failed` den Eintrag `alexa` und `error` den Grund.

Quellen: `homeassistant` (url, token), `homebridge` (url, username, password; Config UI X),
`hue` (url, token; v1-API), `shelly` (url; Gen1 und Gen2+). Verbindung wird vor dem Speichern geprüft.

### Für das Auto

| Methode | Pfad | Body | Antwort |
|---|---|---|---|
| GET | /api/car | | CarState |
| POST | /api/car/devices/:id/set | patch | CarState |
| POST | /api/car/scenes/:id/run | | CarState |

```
CarState { late, home, demo, devices: [{ id, name, room, type, state, online, dim, waiting }], scenes: [{ id, name, icon }] }
```

Höchstens 200 Geräte, Sensoren fallen zuerst weg. Aufschließen wird mit 403 `car_unlock` abgelehnt, Szenen mit
einer solchen Aktion fehlen in der Liste. Ein POST antwortet nach spätestens 1 s mit dem Stand von dann.
Scheitert er erst danach, steht das eine Minute lang in `late: { at, text }`, sonst ist `late` null.

## SSE

- `event: state`, data = State. Beim Verbinden und nach strukturellen Änderungen.
- `event: device`, data = Device. Bei jeder Zustandsänderung.
- `event: activity`, data = Activity.
- Kommentarzeile alle 25 s als Lebenszeichen.

## Schutz

Standardmäßig nur 127.0.0.1. Anfragen mit fremdem `Host` oder fremdem `Origin` werden mit 403 abgewiesen.
Bei `--host` ungleich Loopback ist ein Zugangsschlüssel Pflicht: einmal `/?key=…` öffnen setzt ein
HttpOnly-Cookie (SameSite=Strict), alternativ `Authorization: Bearer …`.

`rulla auto` legt einen zweiten Schlüssel an, der nur für `/api/car` gilt. `rulla auto aus` löscht ihn, das wirkt sofort.
