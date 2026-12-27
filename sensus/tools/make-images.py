#!/usr/bin/env python3
"""Draws the app's icons and the pictures of its pages.  python tools/make-images.py   Needs PySide6-Essentials."""
import os
import re
import sys
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QByteArray, QRectF, Qt  # noqa: E402
from PySide6.QtGui import QGuiApplication, QImage, QPainter  # noqa: E402
from PySide6.QtSvg import QSvgRenderer  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
app = QGuiApplication(sys.argv)
page = open(os.path.join(HERE, "..", "public", "index.html"), encoding="utf-8").read()
car = re.search(r'<svg class="car".*?</svg>', page, re.S).group(0).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ', 1).replace('class="lamp"', 'fill="#FFD23F"')
mark = re.search(r'<svg viewBox="0 0 64 64".*?</svg>', page, re.S).group(0).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ', 1)


def draw(svg, path, w, h, pad=0):
    image = QImage(w, h, QImage.Format_ARGB32)
    image.fill(Qt.transparent)
    p = QPainter(image)
    p.setRenderHint(QPainter.Antialiasing)
    r = QSvgRenderer(QByteArray(svg.encode()))
    assert r.isValid(), path
    r.render(p, QRectF(pad, pad, w - 2 * pad, h - 2 * pad))
    p.end()
    path = os.path.join(HERE, path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    assert image.save(path)


for name, size, pad in (("app_pane", 84, 12), ("icon", 84, 12), ("mini", 80, 12), ("tile_icon", 176, 26)): draw(mark, "assets/%s.png" % name, size, size, pad)
draw(car, "qml/images/car.png", 264, 96)
draw(mark, "qml/images/mark.png", 72, 72)
draw('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 90"><defs><linearGradient id="g"><stop offset="0" stop-color="#FFD23F"/><stop offset="1" stop-color="#FFD23F" stop-opacity="0"/></linearGradient></defs>'
     '<path fill="url(#g)" d="M0 28 480 0V90L0 44Z"/></svg>', "qml/images/beam.png", 480, 90)

icon = lambda body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 84 84">%s</svg>' % body
glass = lambda fill, rib, edge: icon('<rect x="6" y="14" width="72" height="56" rx="7" fill="%s"/><path d="M18 14V70M30 14V70M42 14V70M54 14V70M66 14V70" stroke="%s" stroke-width="3"/>'
                                     '<rect x="6" y="14" width="72" height="56" rx="7" fill="none" stroke="%s" stroke-width="4"/>' % (fill, rib, edge))
line = 'fill="none" stroke="#F3EEE2" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"'
for name, svg in {
    "lamp-off": glass("#34393E", "#454B51", "#8B939A"), "lamp-on": glass("#FFD23F", "#FFE58C", "#FFF1BF"),
    "switch-off": icon('<g %s><rect x="12" y="24" width="60" height="36" rx="18"/></g><circle cx="30" cy="42" r="11" fill="#8B939A"/>' % line),
    "switch-on": icon('<rect x="12" y="24" width="60" height="36" rx="18" fill="#FFD23F"/><circle cx="54" cy="42" r="12" fill="#1D2024"/>'),
    "climate": icon('<circle cx="42" cy="42" r="31" fill="#1D2024" stroke="#F3EEE2" stroke-width="4"/><path stroke="#F3EEE2" stroke-width="4" d="M20 58 25 54M15 38 21 39M27 19 31 25M42 14V20M57 19 53 25M69 38 63 39M64 58 59 54"/>'
                    '<path stroke="#FF6B35" stroke-width="5" stroke-linecap="round" d="M42 44 56 30"/><circle cx="42" cy="44" r="5" fill="#FF6B35"/>'),
    "cover": icon('<g %s><path d="M12 14H72M18 14V70M66 14V70M18 28H66M18 40H66M18 52H66"/></g>' % line),
    "locked": icon('<g %s><rect x="18" y="38" width="48" height="34" rx="5"/><path d="M28 38V26A14 14 0 0 1 56 26V38"/></g><circle cx="42" cy="55" r="5" fill="#F3EEE2"/>' % line),
    "unlocked": icon('<g fill="none" stroke="#FFD23F" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><rect x="18" y="38" width="48" height="34" rx="5"/><path d="M28 38V24A14 14 0 0 1 55 19"/></g><circle cx="42" cy="55" r="5" fill="#FFD23F"/>'),
    "sensor": icon('<g %s><path d="M34 48V20A8 8 0 0 1 50 20V48A15 15 0 1 1 34 48Z"/></g><circle cx="42" cy="59" r="8" fill="#FF6B35"/>' % line),
    "signal": icon('<circle cx="42" cy="42" r="8" fill="#FF6B35"/><g %s><path d="M27 57A21 21 0 0 1 27 27M57 27A21 21 0 0 1 57 57M17 67A35 35 0 0 1 17 17M67 17A35 35 0 0 1 67 67"/></g>' % line),
}.items(): draw(svg, "qml/images/%s.png" % name, 84, 84)
print("done")
