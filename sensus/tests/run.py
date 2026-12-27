#!/usr/bin/env python3
"""Builds the app and runs all its tests side by side.  python tests/run.py"""
import os
import subprocess
import sys
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
subprocess.check_call([sys.executable, os.path.join(HERE, "build.py")], stdout=subprocess.DEVNULL)
jobs = [(" ".join(a), subprocess.Popen([sys.executable, os.path.join(HERE, "tests", a[0]), *a[1:]], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=dict(os.environ, PYTHONIOENCODING="utf-8")))
        for a in (["page.py"], ["emulate.py", "A15"], ["emulate.py", "A9"])]
bad = 0
for name, p in jobs:
    text = p.communicate(timeout=300)[0].decode("utf-8", "replace")
    bad += p.returncode != 0
    print("== %s: %d ok%s" % (name, text.count("ok    "), "" if p.returncode == 0 else ", FAILED\n" + "\n".join(x for x in text.splitlines() if "-v" in sys.argv or not x.startswith("ok"))))
sys.exit(bad != 0)
