import QtQuick 2.0

// the wagon on its road; its light reaches as far as the lamps at home are bright
Item {
    id: me
    property real share: 0
    height: 128
    clip: true
    Rectangle { width: parent.width; height: 40; anchors.bottom: parent.bottom; color: page.asphalt }
    Repeater { model: 9; Rectangle { x: index * 96; y: me.height - 18; width: 48; height: 5; color: "white" } }
    Image {
        x: 268; y: 36; height: 84; source: "images/beam.png"; smooth: true
        width: (me.width - 268) * me.share
        visible: me.share > 0
        Behavior on width { NumberAnimation { duration: 500; easing.type: Easing.OutCubic } }
    }
    Image { x: 20; y: 12; width: 264; height: 96; source: "images/car.png" }
}
