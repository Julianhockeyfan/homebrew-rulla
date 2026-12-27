// shown when main.qml cannot be loaded on this unit (src/main.cpp), so that there is never just a black tile.
// It uses no other file and only the plainest items.
import QtQuick 2.0

Item {
    id: page
    width: 768; height: 1024
    property int safeX: 0
    property int safeY: 0
    property int safeWidth: 0
    property int safeHeight: 0
    property int freeY: 0
    property int layoutState: 0
    property int driving: -1
    property int link: 0
    property string problem: ""
    property string home: ""
    property string reply: ""
    property int replies: 0
    property string version: ""
    signal fullScreenAsked()
    signal ask(string path, string body)
    signal retry()
    Rectangle { x: page.safeX; y: page.safeY; width: page.safeWidth; height: page.safeHeight; color: "#9B2D20" }
    Column {
        x: page.safeX + 40; y: Math.max(page.safeY, page.freeY) + 40; width: page.safeWidth - 80; spacing: 24
        Text { width: parent.width; wrapMode: Text.WordWrap; text: "Rulla passt nicht zu diesem Gerät"; color: "white"; font.pixelSize: 36 }
        Text { width: parent.width; wrapMode: Text.WordWrap; color: "white"; font.pixelSize: 26; text: "Was schiefging, steht in view.log im Ordner homebrew/logs/Rulla." }
    }
}
