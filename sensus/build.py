#!/usr/bin/env python3
"""Builds the Sensus app.

  python build.py            build/pkg: the app folder as it sits on the unit
  python build.py release    the same, then ../packages/0x000000E6-<version>.zip and ../spappstore.json, which Homebrew reads

Needs Python 3.9 or later and `pip install ziglang`. From SensusAndroidAutoPlus, shortened."""
import glob
import hashlib
import json
import os
import shutil
import subprocess
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(HERE, "ihu"))
import manifest  # noqa: E402
import toolchain  # noqa: E402

SDK, OUT, SRC = os.path.join(HERE, "ihu", "openihu"), os.path.join(HERE, "build"), os.path.join(HERE, "src")
CONF = manifest.read_conf(os.path.join(HERE, "app.conf"))
SUMMARY = "Dein Zuhause vom Auto aus: Licht, Heizung, Rollläden und Szenen. Braucht den Rulla-Server zu Hause."


def program():
    out = os.path.join(OUT, "ihu")
    os.makedirs(out, exist_ok=True)
    tc = toolchain.Ihu(SDK, out)
    tc.imports("coredll", [os.path.join(SDK, "spec", "coredll.spec"), os.path.join(HERE, "ihu", "coredll_auto.spec")])
    tc.cxx_imports("qt", os.path.join(SRC, "qt.imports"))
    flags = tc.cflags + ["-ffile-prefix-map=%s=." % HERE, "-Wall", "-Wextra", "-Werror", "-Wno-unused-command-line-argument", "-Wframe-larger-than=3900", '-DAPP_VERSION="%s"' % CONF["VersionName"]]
    objs = []
    for f in sorted(glob.glob(os.path.join(SRC, "*.c")) + glob.glob(os.path.join(SRC, "*.cpp"))):
        o = os.path.join(out, os.path.splitext(os.path.basename(f))[0] + ".o")
        cc = tc.cxx + flags + tc.cxxflags if f.endswith("pp") else tc.cc + flags
        subprocess.check_call(cc + ["-c", "-o", o, f])
        objs.append(o)
    return tc.link(CONF["ViewProcess"], objs, ["coredll", "qt"])


def package():
    exe = program()
    pkg = os.path.join(OUT, "pkg")
    shutil.rmtree(pkg, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "qml"), os.path.join(pkg, "qml"))
    for f in glob.glob(os.path.join(HERE, "assets", "*.png")) + [exe, os.path.join(HERE, "LICENSE"), os.path.join(HERE, "THIRD-PARTY.md")]:
        shutil.copy(f, pkg)
    manifest.write_manifest(CONF, os.path.join(pkg, "ManifestFile.ini"))
    with open(os.path.join(pkg, "store.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump({"version": CONF["VersionName"], "summary": SUMMARY, "author": "Rulla", "ihu": ["3.2"]}, f, ensure_ascii=False)
    return pkg


def release():
    pkg = package()
    pid = "0x%08X" % int(CONF["PackageID"], 0)
    url = "packages/%s-%s.zip" % (pid, CONF["VersionName"])
    os.makedirs(os.path.join(REPO, "packages"), exist_ok=True)
    path = os.path.join(REPO, *url.split("/"))
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for root, dirs, files in os.walk(pkg):
            dirs.sort()
            for f in sorted(files):
                full = os.path.join(root, f)
                info = zipfile.ZipInfo(os.path.relpath(full, pkg).replace(os.sep, "/"), (2026, 1, 1, 0, 0, 0))      # the same bytes each time
                info.compress_type = zipfile.ZIP_DEFLATED
                z.writestr(info, open(full, "rb").read())
    data = open(path, "rb").read()
    index = {"format": 1, "name": "Rulla", "discoverable": False, "apps": [{
        "id": pid, "name": CONF["ApplicationName"], "version": CONF["VersionName"], "versionCode": int(CONF["Version"]),
        "summary": SUMMARY, "author": "Rulla", "url": url, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(), "ihu": ["3.2"]}]}
    with open(os.path.join(REPO, "spappstore.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("%s: %d bytes" % (url, len(data)))


if __name__ == "__main__":
    if sys.argv[1:] == []: print("package folder", package())
    elif sys.argv[1:] == ["release"]: release()
    else: sys.exit(__doc__)
