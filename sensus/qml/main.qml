// The page of Rulla on the head unit. The unit's Qt is 5.1: only QtQuick 2.0, and JavaScript as it was then.
// src/shell.cpp sets the properties of the first block and hears the signals.
import QtQuick 2.0

Item {
    id: page
    width: 768; height: 1024

    property int safeX: 0                          // the place the unit gives to the app
    property int safeY: 0
    property int safeWidth: 748
    property int safeHeight: 0
    property int freeY: 0                          // where a banner of the unit ends
    property int layoutState: 0                    // 3 on the home screen, 4 full screen
    property int driving: -1                       // -1 not told yet, 0 free, 1 the driver is restricted
    property int link: 1                           // 0 not set up, 1 searching, 2 connected, 3 no connection
    property string problem: ""
    property string home: ""                       // what GET /api/car says
    property string reply: ""                      // the answer to a wish, {} or {"error": {"message": ...}}
    property int replies: 0                        // changes with each answer, set after it
    property string version: ""

    signal fullScreenAsked()
    signal ask(string path, string body)
    signal retry()

    property color red: "#9B2D20"
    property color yellow: "#FFD23F"
    property color asphalt: "#1D2024"
    property color back: "#16181B"
    property color card: "#23272B"
    property color raised: "#3A4046"
    property color ink: "#FFFFFF"
    property color soft: "#C9CDD1"

    property bool full: layoutState === 4
    property bool small: layoutState === 3
    property bool parked: false                    // the user has said so, as the car has not told yet
    property bool mayUse: driving === 0 || (driving === -1 && parked)
    onDrivingChanged: { if (driving === 1) parked = false; }
    Timer { interval: 120000; running: page.parked && page.driving === -1; onTriggered: page.parked = false }      // said once, it does not hold for a whole drive
    onLayoutStateChanged: { if (layoutState !== 3 && layoutState !== 4) parked = false; }

    // ---- what is known of the home ----
    property var devices: []
    property var scenes: []
    property var rooms: []
    property string room: ""                       // "": all
    property string homeName: "Zuhause"
    property string summary: ""
    property real share: 0                         // how bright the lamps are, 0 to 1
    property bool known: false
    property var hold: ({})                        // what was just pressed is not overwritten by an answer from before: id -> until when
    property var steps: ({})                       // "+" and "-" pressed several times are one wish: id -> {due, body}
    property string note: ""
    property real lateSeen: 0                      // the last failure that came after its answer

    ListModel { id: rows }

    onHomeChanged: read()
    onRoomChanged: { fill(); list.positionViewAtBeginning(); }
    onRepliesChanged: {
        var r = {};
        try { r = JSON.parse(reply); } catch (e) { r = { error: {} }; }
        if (r.error) { say(r.error.message ? r.error.message : "Das hat nicht geklappt."); hold = {}; read(); }
    }

    function say(text) { note = text; noteTimer.restart(); }
    Timer { id: noteTimer; interval: 6000; onTriggered: page.note = "" }

    function find(id) { for (var i = 0; i < devices.length; i++) if (devices[i].id === id) return devices[i]; return null; }

    function read() {
        var j, i, d, now = Date.now(), old = {};
        if (home === "") return;
        try { j = JSON.parse(home); } catch (e) { return; }
        for (i = 0; i < devices.length; i++) old[devices[i].id] = devices[i];
        for (i = 0; i < j.devices.length; i++) {
            d = j.devices[i];
            if (hold[d.id] > now && old[d.id]) j.devices[i] = old[d.id];
        }
        devices = j.devices;
        if (JSON.stringify(j.scenes) !== JSON.stringify(scenes)) scenes = j.scenes;
        homeName = j.home;
        known = true;
        var names = [], seen = {};
        for (i = 0; i < devices.length; i++) { d = devices[i].room; if (d && !seen["_" + d]) { seen["_" + d] = true; names.push(d); } }
        if (names.join("\n") !== rooms.join("\n")) { rooms = names; if (room !== "" && names.indexOf(room) < 0) room = ""; }
        fill();
        if (j.late && j.late.at !== lateSeen) { lateSeen = j.late.at; say(j.late.text); }
    }

    function number(v, digits) { return v.toFixed(digits).replace(".", ","); }
    function isNumber(v) { return typeof v === "number"; }

    function describe(d) {
        var s = d.state;
        if (!d.online) return "Nicht erreichbar";
        if (d.type === "light") return s.on ? (d.dim && isNumber(s.brightness) ? s.brightness + " % hell" : "An") : "Aus";
        if (d.type === "switch") return s.on ? "An" + (s.power > 0 ? ", " + Math.round(s.power) + " W" : "") : "Aus";
        if (d.type === "climate") {
            var t = isNumber(s.current) ? number(s.current, 1) + " °C" : "";
            return s.mode === "off" ? "Aus" + (t ? ", " + t : "") : "Ziel " + (isNumber(s.target) ? number(s.target, 1) + " °C" : "unbekannt") + (t ? ", jetzt " + t : "");
        }
        if (d.waiting) return "Wird ausgeführt";
        if (d.type === "cover") return !isNumber(s.position) ? "Zustand unbekannt" : s.position >= 100 ? "Offen" : s.position <= 0 ? "Geschlossen" : s.position + " % offen";
        if (d.type === "lock") return s.locked === true ? "Abgeschlossen" : s.locked === false ? "Nicht abgeschlossen" : "Zustand unbekannt";
        if (s.kind === "motion") return s.value ? "Bewegung" : "Keine Bewegung";
        if (s.kind === "contact") return s.value ? "Offen" : "Geschlossen";
        return isNumber(s.value) ? number(s.value, s.kind === "temperature" ? 1 : 0) + " " + s.unit : "Unbekannt";
    }

    function row(d) {
        var s = d.state;
        return { did: d.id, name: d.name, room: d.room ? d.room : "Ohne Raum", type: d.type, online: d.online === true, dim: d.dim === true, waiting: d.waiting === true, on: s.on === true, warm: s.kind === "temperature",
                 level: isNumber(s.brightness) ? s.brightness : 100, locked: s.locked === true ? 1 : s.locked === false ? 0 : -1, says: describe(d) };
    }

    // The list is changed in place, so it does not jump while somebody reads it.
    function fill() {
        var want = [], i, k, r, lights = 0, on = 0, sum = 0, open = 0;
        for (i = 0; i < devices.length; i++) {
            r = row(devices[i]);
            if (room === "" || r.room === room) want.push(r);
            if (r.type === "light" && r.online) { lights++; if (r.on) { on++; sum += r.dim ? r.level : 100; } }
            if (r.type === "lock" && r.locked !== 1) open++;
        }
        share = lights ? sum / lights / 100 : 0;
        summary = (lights ? on + " von " + lights + (lights === 1 ? " Licht an" : " Lichtern an") : devices.length + " Geräte") + (open ? ", nicht alles abgeschlossen" : "");
        var same = want.length === rows.count;
        for (i = 0; same && i < want.length; i++) if (rows.get(i).did !== want[i].did) same = false;
        if (!same) { rows.clear(); for (i = 0; i < want.length; i++) rows.append(want[i]); return; }
        for (i = 0; i < want.length; i++) for (k in want[i]) if (rows.get(i)[k] !== want[i][k]) rows.setProperty(i, k, want[i][k]);
    }

    // ---- wishes ----
    function wish(path, body) {
        if (!mayUse || link !== 2) return false;
        ask(path, JSON.stringify(body));
        return true;
    }
    function keep(id) { hold[id] = Date.now() + 2500; settle.restart(); }
    function setPath(id) { return "/devices/" + encodeURIComponent(id) + "/set"; }
    Timer { id: settle; interval: 2700; onTriggered: page.read() }

    function toggle(id) {
        var d = find(id);
        if (!d || !wish(setPath(id), { on: !d.state.on })) return;
        delete steps[id];
        d.state.on = !d.state.on; keep(id); fill();
    }
    function step(id, way) {
        var d = find(id), body = {};
        if (!d || !mayUse || link !== 2) return;
        if (d.type === "climate") {
            var t = Math.max(5, Math.min(30, (isNumber(d.state.target) ? d.state.target : 20) + way / 2));
            body = { target: t };
            if (d.state.mode === "off" || (steps[id] && steps[id].body.mode)) body.mode = "heat";      // else a unit that cools would change over
            d.state.target = t; if (body.mode) d.state.mode = "heat";
        } else {
            var from = d.state.on ? (isNumber(d.state.brightness) ? d.state.brightness : 100) : 0;
            var l = Math.max(10, Math.min(100, (way > 0 ? Math.floor(from / 10) : Math.ceil(from / 10)) * 10 + way * 10));
            d.state.on = true; d.state.brightness = l; body = { brightness: l };
        }
        steps[id] = { due: Date.now() + 600, body: body };
        keep(id); fill(); stepper.start();
    }
    Timer {
        id: stepper; interval: 150; repeat: true
        onTriggered: {
            var left = 0, now = Date.now(), id;
            for (id in page.steps) {
                if (page.steps[id].due > now) { left++; continue; }
                page.wish(page.setPath(id), page.steps[id].body); page.keep(id);
                delete page.steps[id];
            }
            if (!left) stop();
        }
    }
    function cover(id, position) { if (wish(setPath(id), { position: position })) say(position ? "Wird geöffnet." : "Wird geschlossen."); }
    function lock(id) { if (wish(setPath(id), { locked: true })) say("Wird abgeschlossen."); }
    function scene(s) { if (wish("/scenes/" + encodeURIComponent(s.id) + "/run", {})) say("Szene \u201e" + s.name + "\u201c gestartet."); }

    // what stands in the way, from the most to the least important
    property string stopHead: driving === 1 ? "Während der Fahrt pausiert" : link === 0 ? "Noch nicht eingerichtet" : !mayUse ? "Steht das Auto?" : !known ? (link === 3 ? "Keine Verbindung nach Hause" : "Suche Rulla zu Hause") : ""
    property string stopText: driving === 1 ? "Sobald das Auto steht, kannst du dein Zuhause wieder steuern."
        : link === 0 ? "1. Auf dem Rechner mit Rulla einen USB-Stick einstecken.\n2. Dort im Terminal eingeben: rulla auto und den Ordner des Sticks.\n3. Den Stick hier einstecken. Rulla richtet sich von selbst ein."
        : !mayUse ? "Rulla lässt sich nur im Stand bedienen." : link === 3 ? problem : "Das Auto muss im selben WLAN sein wie dein Rulla-Server."
    property bool stopped: stopHead !== ""

    Rectangle { x: page.safeX; y: page.safeY; width: page.safeWidth; height: page.safeHeight; color: page.back }

    // ---- on the home screen ----
    Item {
        id: tile
        objectName: "tile"
        visible: page.small
        x: page.safeX; y: page.freeY; width: page.safeWidth; height: Math.max(0, page.safeY + page.safeHeight - page.freeY)
        clip: true
        Wall { anchors.fill: parent }
        MouseArea { anchors.fill: parent; onClicked: page.fullScreenAsked() }
        Text { id: tileHead; x: 28; y: 20; width: parent.width - 220; elide: Text.ElideRight; textFormat: Text.PlainText; text: page.stopped ? page.stopHead : page.homeName; color: page.ink; font.pixelSize: 40; font.bold: true }
        Text { x: 28; y: 72; width: parent.width - 56; elide: Text.ElideRight; textFormat: Text.PlainText; visible: !page.stopped; text: page.link === 2 ? page.summary : "Keine Verbindung nach Hause"; color: "#f3dcd8"; font.pixelSize: 25 }
        Text { x: 28; y: 78; width: parent.width - 56; wrapMode: Text.WordWrap; maximumLineCount: 4; elide: Text.ElideRight; textFormat: Text.PlainText; visible: page.stopped; text: page.link === 0 && page.driving !== 1 ? "Tippe hier. Rulla zeigt dir, wie es geht." : page.stopText; color: "#f3dcd8"; font.pixelSize: 25 }
        Press { objectName: "open"; x: parent.width - 28 - width; y: 16; height: 64; label: "Öffnen"; strong: true; onHit: page.fullScreenAsked() }
        Press { objectName: "parkedSmall"; visible: page.stopped && page.driving !== 1 && page.link !== 0 && !page.mayUse; x: 28; y: 150; label: "Ja, es steht"; plain: true; onHit: page.parked = true }
        Grid {
            visible: !page.stopped
            x: 28; y: 122; columns: 2; spacing: 14
            Repeater {
                model: page.scenes.length > 4 ? 4 : page.scenes.length
                Press { width: (tile.width - 70) / 2; height: 70; plain: true; label: page.scenes[index].name; off: page.link !== 2; onHit: page.scene(page.scenes[index]) }
            }
        }
        Drive { width: parent.width; anchors.bottom: parent.bottom; share: page.share; visible: tile.height > 380 }
    }

    // ---- full screen ----
    Item {
        id: sheet
        objectName: "sheet"
        visible: page.full
        x: page.safeX; y: page.safeY; width: page.safeWidth; height: page.safeHeight
        clip: true

        Wall { id: wall; width: parent.width; height: page.stopped ? parent.height : 330 }
        Image { x: 24; y: 20; width: 72; height: 72; source: "images/mark.png" }
        Text { x: 112; y: 18; width: parent.width - 136; elide: Text.ElideRight; textFormat: Text.PlainText; text: page.stopped ? "Rulla" : page.homeName; color: page.ink; font.pixelSize: 40; font.bold: true }
        Text { x: 112; y: 66; width: parent.width - 136; elide: Text.ElideRight; textFormat: Text.PlainText; visible: !page.stopped
               text: page.link === 2 ? page.summary : page.problem !== "" ? page.problem : "Suche Rulla zu Hause"; color: page.link === 2 ? "#f3dcd8" : page.yellow; font.pixelSize: 24 }

        // -- something stands in the way --
        Column {
            visible: page.stopped
            x: 28; y: 180; width: parent.width - 56; spacing: 26
            Text { width: parent.width; wrapMode: Text.WordWrap; text: page.stopHead; color: page.ink; font.pixelSize: 46; font.bold: true }
            Text { width: parent.width; wrapMode: Text.WordWrap; textFormat: Text.PlainText; text: page.stopText; color: "#f3dcd8"; font.pixelSize: 28; lineHeight: 1.25 }
            Press { objectName: "parked"; visible: page.driving !== 1 && page.link !== 0 && !page.mayUse; label: "Ja, das Auto steht"; strong: true; height: 92; big: 30; onHit: page.parked = true }
            Press { objectName: "again"; visible: page.driving !== 1 && page.mayUse && page.link === 3; label: "Noch einmal suchen"; strong: true; height: 92; big: 30; onHit: page.retry() }
        }

        // -- the home --
        Flickable {
            visible: !page.stopped
            x: 0; y: 112; width: parent.width; height: 84
            contentWidth: sceneRow.width + 48; flickableDirection: Flickable.HorizontalFlick; clip: true
            Row {
                id: sceneRow
                x: 24; spacing: 14
                Repeater {
                    model: page.scenes.length
                    Press { plain: true; label: page.scenes[index].name; off: page.link !== 2; onHit: page.scene(page.scenes[index]) }
                }
            }
        }
        Drive { y: wall.height - height; width: parent.width; share: page.share; visible: !page.stopped }
        Drive { anchors.bottom: parent.bottom; width: parent.width; share: 1; visible: page.stopped }
        Flickable {
            id: roomBar
            visible: !page.stopped
            y: wall.height; width: parent.width; height: 88
            contentWidth: roomRow.width + 40; flickableDirection: Flickable.HorizontalFlick; clip: true
            Row {
                id: roomRow
                x: 20; y: 14; spacing: 10
                Press { height: 62; big: 24; label: "Alle Räume"; chosen: page.room === ""; onHit: page.room = "" }
                Repeater {
                    model: page.rooms.length
                    Press { height: 62; big: 24; label: page.rooms[index]; chosen: page.room === page.rooms[index]; onHit: page.room = page.rooms[index] }
                }
            }
        }
        ListView {
            id: list
            objectName: "list"
            visible: !page.stopped
            y: wall.height + 88; width: parent.width; height: Math.max(0, parent.height - y)
            clip: true
            model: rows
            delegate: Device { }
            section.property: page.room === "" ? "room" : ""
            section.delegate: Item {
                width: page.safeWidth; height: 54
                Text { x: 24; anchors.verticalCenter: parent.verticalCenter; text: section; textFormat: Text.PlainText; color: page.soft; font.pixelSize: 26; font.bold: true }
            }
        }
        Text { anchors.centerIn: list; visible: !page.stopped && rows.count === 0; text: "Hier ist noch kein Gerät."; color: page.soft; font.pixelSize: 26 }
    }

    // ---- what has just happened ----
    Rectangle {
        objectName: "note"
        visible: page.note !== "" && (page.full || page.small)
        x: page.safeX + 20; width: page.safeWidth - 40; height: noteText.paintedHeight + 40; radius: 8
        y: page.small ? page.safeY + page.safeHeight - height - 20 : page.safeY + 10      // never over a button that may be needed now
        color: page.yellow
        Text { id: noteText; x: 24; y: 20; width: parent.width - 48; wrapMode: Text.WordWrap; textFormat: Text.PlainText; text: page.note; color: page.asphalt; font.pixelSize: 26; font.bold: true }
        MouseArea { anchors.fill: parent; onClicked: page.note = "" }
    }
}
