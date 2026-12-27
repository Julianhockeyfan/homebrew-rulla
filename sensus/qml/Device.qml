import QtQuick 2.0

// one device: its picture, name and state, and on the right what can be done with it. The roles come from page.rows.
Item {
    id: me
    width: page.safeWidth; height: 116
    property bool idle: page.link !== 2 || !model.online
    Rectangle { x: 20; width: parent.width - 40; height: 106; radius: 8; color: page.card }
    Item {
        x: 36; y: 11; width: 84; height: 84; opacity: model.online ? 1 : 0.4
        Image {
            visible: model.type !== "light"
            source: model.type === "switch" ? (model.on ? "images/switch-on.png" : "images/switch-off.png")
                  : model.type === "climate" ? "images/climate.png" : model.type === "cover" ? "images/cover.png"
                  : model.type === "lock" ? (model.locked === 0 ? "images/unlocked.png" : "images/locked.png") : model.warm ? "images/sensor.png" : "images/signal.png"
        }
        Image { visible: model.type === "light"; source: "images/lamp-off.png" }
        Item {                                         // the glass fills from below
            visible: model.type === "light" && model.on
            clip: true
            anchors.bottom: parent.bottom
            width: 84; height: 14 + 56 * Math.max(0.15, model.dim ? model.level / 100 : 1)
            Image { anchors.bottom: parent.bottom; source: "images/lamp-on.png" }
        }
    }
    Column {
        x: 140; anchors.verticalCenter: parent.verticalCenter; anchors.verticalCenterOffset: -5
        width: buttons.x - 156; spacing: 4
        Text { width: parent.width; elide: Text.ElideRight; text: model.name; textFormat: Text.PlainText; color: page.ink; font.pixelSize: 28; font.bold: true }
        Text { width: parent.width; elide: Text.ElideRight; text: model.says; textFormat: Text.PlainText; color: page.soft; font.pixelSize: 24 }
    }
    MouseArea {
        x: 20; width: buttons.x - 28; height: 106
        enabled: !me.idle && (model.type === "light" || model.type === "switch")
        onClicked: page.toggle(model.did)
    }
    Row {
        id: buttons
        spacing: 10; y: 15
        x: parent.width - 36 - width
        Press { visible: model.type === "light" && model.dim; width: 80; label: "\u2013"; big: 38; off: me.idle || !model.on; onHit: page.step(model.did, -1) }
        Press { visible: model.type === "light" && model.dim; width: 80; label: "+"; big: 38; off: me.idle; onHit: page.step(model.did, 1) }
        Press { visible: model.type === "climate"; width: 80; label: "\u2013"; big: 38; off: me.idle; onHit: page.step(model.did, -1) }
        Press { visible: model.type === "climate"; width: 80; label: "+"; big: 38; off: me.idle; onHit: page.step(model.did, 1) }
        Press { visible: model.type === "light" || model.type === "switch"; width: 96; label: model.on ? "Aus" : "An"; strong: !model.on; off: me.idle; onHit: page.toggle(model.did) }
        Press { visible: model.type === "cover"; width: 96; label: "Auf"; off: me.idle; onHit: page.cover(model.did, 100) }
        Press { visible: model.type === "cover"; width: 96; label: "Zu"; off: me.idle; onHit: page.cover(model.did, 0) }
        Press { visible: model.type === "lock" && model.locked !== 1; label: "Abschließen"; strong: true; off: me.idle || model.waiting; onHit: page.lock(model.did) }
    }
}
