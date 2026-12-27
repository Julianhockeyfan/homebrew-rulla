import QtQuick 2.0

// the red plank wall
Rectangle {
    id: me
    color: page.red
    clip: true
    Repeater { model: Math.ceil(me.width / 62); Rectangle { x: 58 + index * 62; width: 3; height: me.height; color: "#7c2219" } }
}
