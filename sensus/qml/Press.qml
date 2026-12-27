import QtQuick 2.0

// a button: "strong" is the main thing to do, "plain" sits on the red wall
Rectangle {
    id: me
    property string label: ""
    property bool strong: false
    property bool plain: false
    property bool chosen: false
    property bool off: false
    property int big: 26
    signal hit()
    width: words.paintedWidth + 48; height: 76; radius: 6
    opacity: off ? 0.4 : 1
    color: strong || chosen ? page.yellow : plain ? "transparent" : page.raised
    border.width: plain ? 3 : 0
    border.color: "#e2b9b3"
    Rectangle { anchors.fill: parent; radius: parent.radius; color: "white"; opacity: area.pressed && !me.off ? 0.25 : 0 }
    Text {
        id: words
        anchors.centerIn: parent
        text: me.label; textFormat: Text.PlainText
        color: me.strong || me.chosen ? page.asphalt : page.ink
        font.pixelSize: me.big; font.bold: true
    }
    MouseArea { id: area; anchors.fill: parent; onClicked: { if (!me.off) me.hit(); } }
}
