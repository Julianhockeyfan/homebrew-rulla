#!/usr/bin/env python3
"""The page (qml/) with the PC's Qt 6: that it loads, that its buttons say the right thing, and pictures of it in build/page/.
The unit's Qt is 5.1, so everything it uses is also looked up in what was there in Qt Quick 2.0. The idea and the list are
SensusAndroidAutoPlus's (tests/page.py).   Needs PySide6-Essentials; the state comes from tests/home.json."""
import json
import os
import re
import sys
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
os.environ.setdefault("QT_QUICK_BACKEND", "software")
from PySide6.QtCore import QObject, QPoint, QPointF, QRectF, Qt, QUrl  # noqa: E402
from PySide6.QtGui import QColor, QFont, QFontDatabase, QGuiApplication  # noqa: E402
from PySide6.QtQuick import QQuickItem, QQuickView  # noqa: E402
from PySide6.QtTest import QTest  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "build", "page")
os.makedirs(OUT, exist_ok=True)
fails = []


def check(what, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + what + ("" if ok else "  -> %s" % (detail,)))
    if not ok: fails.append(what)


QML = {f: open(os.path.join(HERE, "qml", f), encoding="utf-8").read() for f in sorted(os.listdir(os.path.join(HERE, "qml"))) if f.endswith(".qml")}
text = re.sub(r"//.*", "", "\n".join(QML.values()))
used = set(re.findall(r"(?:^|[;{(\s:])([A-Z]\w+)(?: on \w+)? \{", text))
check("only elements of Qt Quick 2.0", used <= {"Item", "Rectangle", "Text", "Image", "Column", "Row", "Grid", "Repeater", "MouseArea", "NumberAnimation", "Behavior", "Timer", "Flickable", "ListView", "ListModel"} | {f[:-4] for f in QML}, used)
check("one import, version 2.0", set(re.findall(r"^import .*", text, re.M)) == {"import QtQuick 2.0"})
LACKING = re.compile(r"\bdrag\s*[.{]|\bDrag\b|\bCanvas\b|\bmipmap\b|\b(left|right|top|bottom)?[pP]adding:|=>|`|\blet\s+\w+\s*=|\bconst\s+\w"
                     r"|\.(includes|startsWith|endsWith|repeat|padStart|padEnd|findIndex|entries|values)\("
                     r"|Object\.(assign|values|entries)|Number\.is|Math\.(sign|trunc|log10|hypot)|\bfor\s*\([^;)]* of |onPressed: \(|\bfunction\s*\(.*=")
for f, s in QML.items(): check("nothing the unit's Qt lacks: " + f, not LACKING.search(re.sub(r"//.*", "", s)), LACKING.search(re.sub(r"//.*", "", s)))
check("no text under 24 px", min(int(n) for n in re.findall(r"(?:pixelSize|big): (\d+)", text)) >= 24)
cpp = open(os.path.join(HERE, "src", "shell.cpp"), encoding="utf-8").read()
set_by_program = set(re.findall(r'\bset\("(\w+)"', cpp))
for f in ("main.qml", "Rescue.qml"):
    lacking = set_by_program - set(re.findall(r"^    property \w+ (\w+)", QML[f], re.M))
    check("%s has every property the program sets" % f, not lacking, lacking)
pics = set(re.findall(r'"images/([\w-]+\.png)"', text))
check("every picture is there and used", pics == set(os.listdir(os.path.join(HERE, "qml", "images"))), pics ^ set(os.listdir(os.path.join(HERE, "qml", "images"))))

app = QGuiApplication([])
for f in ("C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/segoeuib.ttf"):
    if os.path.exists(f): QFontDatabase.addApplicationFont(f)
app.setFont(QFont("Segoe UI"))
view = QQuickView()
warnings = []
view.engine().warnings.connect(lambda ws: warnings.extend(w.toString() for w in ws))
view.setResizeMode(QQuickView.SizeRootObjectToView)
view.setColor(QColor("#304050"))
view.resize(768, 1024)
view.setSource(QUrl.fromLocalFile(os.path.join(HERE, "qml", "main.qml")))
root = view.rootObject()
check("it loads", root is not None, [e.toString() for e in view.errors()])
if not root: sys.exit(1)
asked, full, again = [], [], []
root.ask.connect(lambda p, b: asked.append((p, json.loads(b))))
root.fullScreenAsked.connect(lambda: full.append(1))
root.retry.connect(lambda: again.append(1))
view.show()

HOME = json.load(open(os.path.join(HERE, "tests", "home.json"), encoding="utf-8"))
FULL = dict(safeX=10, safeY=56, safeWidth=748, safeHeight=856, freeY=56, layoutState=4)
SMALL = dict(safeX=8, safeY=320, safeWidth=748, safeHeight=576, freeY=499, layoutState=3)


def put(**k):
    for name, v in k.items(): root.setProperty(name, v)
    QTest.qWait(60)


def items(item=None, clip=None):
    """every item that can be seen, with the part of it that no list cuts off"""
    item = item or root
    box = item.mapRectToScene(QRectF(0, 0, item.width(), item.height()))
    clip = clip or QRectF(0, 0, 768, 1024)
    if item.clip(): clip = clip.intersected(box)
    yield item, box, clip
    for c in item.childItems():
        if c.isVisible() and c.opacity() > 0: yield from items(c, clip)


def kind(i): return i.metaObject().className()
def words(): return [(i, b, c) for i, b, c in items() if "Text" in kind(i) and i.property("text")]
def reads(): return " | ".join(i.property("text") for i, _, _ in words())


def look(name):
    QTest.qWait(650)
    x, y, w, h = (root.property(p) for p in ("safeX", "safeY", "safeWidth", "safeHeight"))
    y, h = (root.property("freeY"), y + h - root.property("freeY"))
    place, bad = QRectF(x, y, w, h), []
    for i, b, c in words():
        size = QRectF(b.x(), b.y(), i.property("paintedWidth"), i.property("paintedHeight"))
        if size.width() > b.width() + 2: bad.append("too wide: " + i.property("text"))
        seen = size.intersected(c)
        if not seen.isEmpty() and not place.adjusted(-1, -1, 1, 1).contains(seen): bad.append("outside: " + i.property("text"))
    check("%s: every text fits and is inside" % name, not bad, bad)
    view.grabWindow().save(os.path.join(OUT, name + ".png"))


def press(label, near=None):
    """the button with this text; near: in the line of the device with this name"""
    line = next(b for i, b, _ in words() if i.property("text") == near) if near else None
    for i, b, c in items():
        if i.property("label") != label or not i.isVisible(): continue
        if line and abs(b.center().y() - line.center().y()) > 45: continue
        if not c.contains(b.center()): continue
        QTest.mouseClick(view, Qt.LeftButton, Qt.NoModifier, b.center().toPoint()); QTest.qWait(40)
        return True
    return False


put(version="1.0.0", link=0, **FULL)
check("not set up: it says how", "rulla auto" in reads()); look("einrichten")
put(link=1)
check("before the car has told anything it asks", "Steht das Auto?" in reads()); look("steht")
check("yes", press("Ja, das Auto steht") and root.property("mayUse"))
check("then it searches", "Suche Rulla zu Hause" in reads())
put(link=3, problem="Rulla ist nicht erreichbar. Ist das Auto im WLAN zu Hause?")
look("keine-verbindung"); check("search again", press("Noch einmal suchen") and again == [1])
put(link=2, problem="", home=json.dumps(HOME))
check("the home is there", "Mein Zuhause" in reads() and "von 7 Lichtern an" in reads(), reads()); look("zuhause")

check("a room", press("Flur") and root.property("room") == "Flur"); root.setProperty("room", "Wohnzimmer"); look("raum")
check("a lamp on", press("An", "Deckenlicht") and asked[-1] == ("/devices/demo%3Awz-decke/set", {"on": True}), asked)
check("at once on the screen", press("Aus", "Deckenlicht") and asked[-1][1] == {"on": False}, asked)
n = len(asked)
for _ in range(3): press("+", "Stehlampe")
QTest.qWait(1000)
check("three times + is one wish", asked[n:] == [("/devices/demo%3Awz-steh/set", {"brightness": 70})], asked[n:])
n = len(asked); press("\u2013", "Heizung Wohnzimmer"); QTest.qWait(1000)
check("heating, half a degree", asked[n:] == [("/devices/demo%3Awz-heizung/set", {"target": 20.5})], asked[n:])
cold = json.loads(json.dumps(HOME)); next(d for d in cold["devices"] if d["id"] == "demo:wz-heizung")["state"]["mode"] = "off"
QTest.qWait(2800); put(home=json.dumps(cold)); n = len(asked); press("+", "Heizung Wohnzimmer"); press("+", "Heizung Wohnzimmer"); QTest.qWait(1000)
check("heating that is off is turned on", asked[n:] == [("/devices/demo%3Awz-heizung/set", {"target": 22, "mode": "heat"})], asked[n:])
moving = json.loads(json.dumps(HOME)); next(d for d in moving["devices"] if d["id"] == "demo:wz-rollladen")["waiting"] = True
moving["late"] = {"at": 1798400000000, "text": "Haustür: Das Schloss klemmt."}
put(home=json.dumps(moving)); check("a failure that comes late is told", "Das Schloss klemmt." in reads())
put(note="", home=json.dumps(moving) + " "); check("but once", "Das Schloss klemmt." not in reads())
check("a moving shutter can be sent back", press("Auf", "Rollladen Wohnzimmer") and asked[-1][1] == {"position": 100}, asked[-1])
check("a shutter", press("Zu", "Rollladen Wohnzimmer") and asked[-1] == ("/devices/demo%3Awz-rollladen/set", {"position": 0}), asked[-1])
look("meldung")
root.setProperty("room", ""); QTest.qWait(50)
check("a scene", press("Gute Nacht") and re.match(r"/scenes/[\w%-]+/run$", asked[-1][0]), asked[-1])
put(note="")

before = json.dumps(HOME); changed = json.loads(before)
door = next(d for d in changed["devices"] if d["type"] == "lock"); door["state"]["locked"] = False
QTest.qWait(2800); put(home=json.dumps(changed)); root.setProperty("room", "Flur"); QTest.qWait(50)
check("an open door is told", "nicht alles abgeschlossen" in reads()); look("tuer")
check("it can be locked", press("Abschließen", "Haustür") and asked[-1] == ("/devices/demo%3Aflur-tuer/set", {"locked": True}), asked[-1])
put(home=before)
check("a locked door has no button", not press("Aufschließen", "Haustür") and not press("Abschließen", "Haustür"))
put(reply='{"error":{"message":"Das Gerät antwortet nicht."}}', replies=5)
check("an error is shown", "Das Gerät antwortet nicht." in reads())

n = len(asked); put(link=3, problem="Rulla ist nicht erreichbar.", room="Wohnzimmer")
press("An", "Deckenlicht"); press("+", "Stehlampe"); QTest.qWait(900)
check("nothing is asked without a connection", len(asked) == n, asked[n:]); put(note=""); look("getrennt")
put(link=2, driving=1); look("fahrt")
check("while driving there is nothing to press", "Während der Fahrt pausiert" in reads() and not any(i.property("label") for i, _, _ in items()), reads())
root.setProperty("parked", True)
check("and nothing goes round it", not root.property("mayUse"))
put(driving=0); check("standing: it is back", root.property("mayUse") and "Mein Zuhause" in reads())
put(**SMALL); look("startbildschirm")
n = len(asked); check("a scene from the home screen", press("Alles aus") and len(asked) == n + 1)
check("open", press("Öffnen") and full == [1])
put(note="", driving=-1, parked=False); look("startbildschirm-steht"); check("yes, small", press("Ja, es steht") and root.property("mayUse"))
put(layoutState=2); check("put away, it asks again next time", not root.property("mayUse"))

put(driving=0, room="", **FULL)
many = {"home": "Ein Haus mit einem wirklich sehr langen Namen, der nicht passt", "demo": False, "scenes": [{"id": "s%d" % i, "name": "Szene mit langem Namen %d" % i, "icon": "sun"} for i in range(20)],
        "devices": [{"id": "x:%d" % i, "name": "Gerät mit einem sehr langen Namen Nummer %d" % i, "room": "Raum %d" % (i // 9), "type": t, "state": s, "online": i % 7 != 0, "dim": True, "waiting": i % 5 == 0}
                    for i in range(200) for t, s in [[("light", {"on": True}), ("switch", {"on": True, "power": 1200.4}), ("climate", {"target": None, "current": None, "mode": "heat"}), ("cover", {"position": None}), ("lock", {"locked": None}), ("sensor", {"kind": "power", "value": None, "unit": "W"})][i % 6]]]}
put(home=json.dumps(many)); look("viel")
put(home="{kaputt"); put(home=json.dumps({"home": "Leer", "demo": False, "devices": [], "scenes": []}))
check("an empty home", "Hier ist noch kein Gerät." in reads()); look("leer")
check("no warnings from Qt", not warnings, warnings[:8])
print("%d failed" % len(fails) if fails else "all good")
sys.stdout.flush()
os._exit(1 if fails else 0)
